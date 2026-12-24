import type { DriveStatus } from "./drive-link";
import { nodeActivity, parseHistoryImages, type ComfyImage } from "./image-gen";

/**
 * Follow one ComfyUI render from queue to saved image, with live progress, and no fixed
 * deadline: a long first load (models moving into the GPU) is normal and must not look like a
 * failure. It only stops on a real error (ComfyUI says so), when ComfyUI stays unreachable,
 * or when the job disappears (e.g. ComfyUI restarted).
 *
 * Progress comes from, in order: the drive server's watcher (works remotely too), ComfyUI's
 * own live feed (when it's on this computer), and always polling of /queue + /history.
 */

export type RenderPhase = "sending" | "queued" | "loading" | "prompt" | "sampling" | "decoding" | "saving" | "done" | "error" | "cancelled";

export type RenderStatus = {
  phase: RenderPhase;
  /** Plain-words line for the UI. */
  text: string;
  /** Jobs ahead of this one. */
  ahead?: number;
  step?: number;
  steps?: number;
  elapsedMs: number;
  /** Estimated time left while sampling. */
  etaMs?: number;
};

export type RenderResult = { images: ComfyImage[]; error?: string; cancelled?: boolean };

type Live = { node?: string | null; value?: number; max?: number; error?: string; done?: boolean; cached?: string[] };

const phaseOf = (classType: string | undefined): RenderPhase => {
  const c = classType ?? "";
  if (/Loader/.test(c)) return "loading";
  if (/AceMusic.*(ABC|Encode)|^TextEncodeAceMusic/.test(c)) return "prompt";
  if (/CLIPTextEncode|Conditioning|FluxGuidance|ModelSampling/.test(c)) return "prompt";
  if (/KSampler|Sampler/.test(c)) return "sampling";
  if (/VAEDecode/.test(c)) return "decoding";
  if (/Save(Image|Audio|Video)/.test(c)) return "saving";
  return "loading";
};

/** A readable reason from ComfyUI's execution_error / history messages. */
export function comfyErrorText(raw: unknown): string {
  const r = (raw ?? {}) as { exception_message?: string; exception_type?: string; node_type?: string };
  const msg = (r.exception_message ?? "").trim();
  if (/out of memory|OutOfMemory|CUDA error: out of memory/i.test(msg))
    return "The GPU ran out of memory. Use the 8-bit Flux or Z-Image Turbo, a smaller size, or batch 1.";
  if (/not in list|No such file|FileNotFound/i.test(msg)) return `A model file is missing: ${msg.slice(0, 200)}`;
  return `${r.node_type ? `${r.node_type}: ` : ""}${msg || r.exception_type || "ComfyUI reported an error"}`.slice(0, 300);
}

/** Read /history/{id}: images when done, or the error ComfyUI recorded. */
export function readHistory(history: unknown, promptId: string): { images: ComfyImage[]; error?: string; finished: boolean } {
  const entry = (history as Record<string, { status?: { status_str?: string; completed?: boolean; messages?: [string, unknown][] } }> | null)?.[promptId];
  if (!entry) return { images: [], finished: false };
  const images = parseHistoryImages(history, promptId);
  const st = entry.status;
  if (st?.status_str === "error") {
    const err = st.messages?.find(([k]) => k === "execution_error")?.[1];
    return { images, error: comfyErrorText(err), finished: true };
  }
  return { images, finished: !!st?.completed || images.length > 0 };
}

/** Where this job is in ComfyUI's queue: running, number ahead, or not there. */
export function queuePosition(queue: unknown, promptId: string): { running: boolean; ahead: number | null } {
  const q = queue as { queue_running?: unknown[][]; queue_pending?: unknown[][] } | null;
  const running = (q?.queue_running ?? []).some((j) => j[1] === promptId);
  if (running) return { running: true, ahead: 0 };
  const pending = [...(q?.queue_pending ?? [])].sort((a, b) => Number(a[0]) - Number(b[0]));
  const idx = pending.findIndex((j) => j[1] === promptId);
  if (idx < 0) return { running: false, ahead: null };
  return { running: false, ahead: idx + (q?.queue_running?.length ?? 0) };
}

/** Stop a job: take it out of the queue, or interrupt it if it's running. */
export async function cancelRender(baseUrl: string, promptId: string): Promise<void> {
  const base = baseUrl.replace(/\/$/, "");
  const post = (path: string, body?: unknown) =>
    fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) }).catch(() => undefined);
  await post("/queue", { delete: [promptId] });
  await post("/interrupt");
}

/** Open ComfyUI's own live feed (only works when ComfyUI is directly reachable, not via a tunnel). */
function openSocket(baseUrl: string, promptId: string, onLive: (l: Live) => void): (() => void) | null {
  if (typeof WebSocket === "undefined" || !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(baseUrl)) return null;
  try {
    const ws = new WebSocket(`${baseUrl.replace(/^http/, "ws").replace(/\/$/, "")}/ws?clientId=ogbot-${Math.random().toString(36).slice(2)}`);
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return; // binary = preview frames
      try {
        const m = JSON.parse(e.data) as { type: string; data: Record<string, unknown> };
        const d = m.data ?? {};
        if (d["prompt_id"] && d["prompt_id"] !== promptId) return;
        if (m.type === "executing") onLive({ node: (d["node"] as string | null) ?? null, ...(d["node"] == null ? { done: true } : {}) });
        else if (m.type === "progress") onLive({ value: Number(d["value"]), max: Number(d["max"]), ...(d["node"] ? { node: d["node"] as string } : {}) });
        else if (m.type === "execution_cached") onLive({ cached: (d["nodes"] as string[]) ?? [] });
        else if (m.type === "execution_error") onLive({ error: comfyErrorText(d) });
        else if (m.type === "execution_success") onLive({ done: true });
      } catch {
        /* ignore */
      }
    };
    return () => ws.close();
  } catch {
    return null;
  }
}

/**
 * Follow a queued render until it finishes, fails, or is cancelled.
 * `graph` maps node ids to class types so progress reads in plain words.
 */
export async function watchRender(
  baseUrl: string,
  promptId: string,
  opts: {
    graph?: Record<string, unknown>;
    signal?: AbortSignal;
    onStatus?: (s: RenderStatus) => void;
    /** Drive server base (local or tunnel): its watcher gives step progress remotely too. */
    driveBase?: string | null;
    pollMs?: number;
    /** Give up when ComfyUI can't be reached for this long (not while it's busy). */
    unreachableMs?: number;
    /** Give up when the job is in neither the queue nor history for this long. */
    lostMs?: number;
  } = {},
): Promise<RenderResult> {
  const base = baseUrl.replace(/\/$/, "");
  const t0 = Date.now();
  const pollMs = opts.pollMs ?? 1500;
  const classOf = (id?: string | null) => (id ? ((opts.graph?.[id] as { class_type?: string } | undefined)?.class_type ?? undefined) : undefined);
  let live: Live = {};
  let lastReach = Date.now();
  let missingSince: number | null = null;
  let stepT0: number | null = null;
  let lastStatus = "";

  const emit = (s: Omit<RenderStatus, "elapsedMs">) => {
    const full = { ...s, elapsedMs: Date.now() - t0 };
    const key = `${s.phase}|${s.text}|${s.step}|${s.ahead}`;
    if (key !== lastStatus || s.phase === "sampling") {
      lastStatus = key;
      opts.onStatus?.(full);
    }
  };
  const fromLive = (ahead: number | null, running: boolean) => {
    if (live.error) return;
    const cls = classOf(live.node);
    if (live.value != null && live.max) {
      if (stepT0 == null) stepT0 = Date.now();
      const perStep = live.value > 1 ? (Date.now() - stepT0) / (live.value - 1) : undefined;
      const eta = perStep ? Math.round(perStep * (live.max - live.value)) : undefined;
      const sampling = cls ? phaseOf(cls) === "sampling" : true;
      if (sampling) {
        emit({ phase: "sampling", text: `Rendering · step ${live.value} of ${live.max}`, step: live.value, steps: live.max, ...(eta != null ? { etaMs: eta } : {}) });
        return;
      }
    }
    if (live.node) {
      const ph = phaseOf(cls);
      emit({ phase: ph, text: ph === "loading" && Date.now() - t0 > 20_000 ? "Loading models into the GPU (the first render after a restart takes longest)" : nodeActivity(cls) });
      return;
    }
    if (running)
      emit({
        phase: "loading",
        text:
          Date.now() - t0 > 20_000
            ? "Loading the models into the GPU (the first render after a restart takes a minute or two)"
            : "Starting on the GPU",
      });
    else if (ahead != null) emit({ phase: "queued", text: ahead > 0 ? `Waiting in line · ${ahead} ahead` : "Next in line", ahead });
  };

  const close = openSocket(base, promptId, (l) => {
    if (l.value != null && l.node !== undefined && l.node !== live.node) stepT0 = null;
    live = { ...live, ...l };
    if (l.node && l.value == null) {
      delete live.value;
      delete live.max;
    }
  });

  try {
    emit({ phase: "queued", text: "Sent to ComfyUI" });
    for (;;) {
      if (opts.signal?.aborted) {
        await cancelRender(base, promptId);
        return { images: [], cancelled: true };
      }
      // Drive watcher (remote-friendly live progress).
      if (opts.driveBase) {
        try {
          const r = await fetch(`${opts.driveBase.replace(/\/$/, "")}/og/comfy/progress?id=${encodeURIComponent(promptId)}`, opts.signal ? { signal: opts.signal } : {});
          if (r.ok) {
            const d = (await r.json()) as Live & { known?: boolean };
            if (d.known) live = { ...live, ...d };
          }
        } catch {
          /* old kit or drive busy: fall back */
        }
      }
      if (live.error) return { images: [], error: live.error };

      let ahead: number | null = null;
      let running = false;
      try {
        const [hRes, qRes] = await Promise.all([fetch(`${base}/history/${promptId}`), fetch(`${base}/queue`)]);
        lastReach = Date.now();
        if (hRes.ok) {
          const h = readHistory(await hRes.json(), promptId);
          if (h.error) return { images: [], error: h.error };
          if (h.finished && h.images.length) {
            emit({ phase: "done", text: "Done" });
            return { images: h.images };
          }
          if (h.finished) return { images: [], error: "ComfyUI finished without saving anything." };
        }
        if (qRes.ok) ({ running, ahead } = queuePosition(await qRes.json(), promptId));
        if (!running && ahead == null) {
          missingSince ??= Date.now();
          if (Date.now() - missingSince > (opts.lostMs ?? 45_000))
            return { images: [], error: "ComfyUI lost this job (it may have restarted). Try again." };
        } else missingSince = null;
      } catch {
        if (Date.now() - lastReach > (opts.unreachableMs ?? 120_000))
          return { images: [], error: "ComfyUI stopped answering. Check the laptop is on and docked, then try again." };
        emit({ phase: live.node ? phaseOf(classOf(live.node)) : "loading", text: "ComfyUI is busy, waiting for it to answer…" });
      }
      fromLive(ahead, running);
      await new Promise<void>((r) => {
        const t = setTimeout(r, pollMs);
        opts.signal?.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
      });
    }
  } finally {
    close?.();
  }
}

/**
 * What Image Studio says while ComfyUI is off, from the drive's own report (kit 1.8.2+).
 * `retry` = keep checking by itself. Pure + tested.
 */
export function comfyOffNote(
  status: Pick<DriveStatus, "tier" | "comfy" | "version"> | null,
  where: string,
): { title: string; body: string; retry: boolean } {
  const c = status?.comfy;
  if (!status)
    return {
      title: "The image engine is off.",
      body: "Turn on the Pocket 4 docked to the RTX 5080. This page checks again by itself.",
      retry: true,
    };
  if (status.tier !== "ultra")
    return {
      title: "The image engine needs the RTX 5080.",
      body: `Dock the Pocket 4 to the RTX 5080: ComfyUI starts by itself within a minute.`,
      retry: true,
    };
  switch (c?.state) {
    case "starting":
      return { title: `The image engine is starting on ${where}.`, body: "This takes up to two minutes. This page connects by itself.", retry: true };
    case "stopped":
      return { title: `The image engine stopped on ${where}.`, body: "It's restarting by itself. This page connects as soon as it's back.", retry: true };
    case "crashed":
      return {
        title: `The image engine keeps stopping on ${where}.`,
        body: `${c.error ? `Last error: ${c.error} ` : ""}It tries again in a few minutes. A smaller model (8-bit Flux or SDXL) or batch 1 usually fixes it.`,
        retry: true,
      };
    case "not_installed":
      return { title: "ComfyUI isn't on the drive yet.", body: "Run the 1-click setup on the docked Pocket 4 to install it.", retry: false };
    default:
      return {
        title: "The image engine is off.",
        body: `${where} is docked but ComfyUI isn't answering. It restarts by itself once the kit has updated (kit 1.8.2). This page checks again by itself.`,
        retry: true,
      };
  }
}
