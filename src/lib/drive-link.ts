import { useSyncExternalStore } from "react";
import { supabase } from "./supabase";
import { connectors } from "./connectors";
import type { BrainView, CloudStatus, WorkerView } from "./brain-types";
import { MAX_PARAMS_B, setAutoCap, swapModel } from "./orchestrator";
import { listOllama, streamOllama } from "./mv-pipeline";

/**
 * Drive link: the website is only the front end; the AI runs on the drive.
 *
 *  1. Drive plugged into this computer → talk to its server at 127.0.0.1:11500 (works offline).
 *  2. Otherwise, signed in as D.EV → look up the drive's current tunnel address (it registers
 *     itself whenever it's online) and talk to it remotely, from any device.
 *  3. Otherwise, a plain local Ollama on 11434 still works directly.
 *
 * The Ollama / ComfyUI connector addresses are pointed at whichever route is live, and remote
 * requests get the signed-in Supabase token added, so every studio tool works unchanged.
 */

export const LOCAL_DRIVE = "http://127.0.0.1:11500";
const LOCAL_OLLAMA = "http://127.0.0.1:11434";
const LOCAL_COMFY = "http://127.0.0.1:8188";

export type DriveHardware = {
  gpu: string | null;
  vram_gb: number;
  rtx5080: boolean;
  cpu?: string;
  ram_gb?: number | null;
  tier: "ultra" | "handheld";
  max_params_b?: number;
  /** From kit 1.4.0: which computer this is ("intel" or "pocket"). */
  machine?: string;
};
export type DriveStatus = {
  ok: boolean;
  version: string;
  hardware: DriveHardware;
  tier: "ultra" | "handheld";
  services: { ollama: boolean; comfyui: boolean };
  /** Kit 1.8.2+: ComfyUI restarts itself after a crash; this says where it is. */
  comfy?: {
    state: "running" | "starting" | "stopped" | "crashed" | "needs_dock" | "not_installed";
    error: string;
  };
  /** Kit 1.8.7+: OG BOT's signal engine and copy bot on this PC (Windows only; null until checked). */
  apps?: OgBotApps | null;
  online: boolean;
  public_url: string | null;
  registered: boolean;
  /** Kit 1.9.7: the home Wi-Fi link (which other machines it can hear right now). */
  home_link?: { port: number; peers: string[] };
  /** Kit 1.9.8: Forge OFF (game mode) on that computer: no AI there until FORGE ON. */
  forge_off?: boolean;
  /** Kit 1.9.32: Claude can plan Create ideas on this computer (og_plan.py). */
  planner?: boolean;
  /** Kit 1.9.33: how much of the Claude plan is left (warn at 30% left). */
  claude_usage?: { left: number; window: string; resets_at: string; warn: boolean } | null;
  /** Who is in charge, the small jobs the Intel does, and the owner's Claude and ChatGPT sign-ins (docs/INTERFACE_CONTRACT.md). */
  brain?: BrainView | null;
  worker?: WorkerView | null;
  cloud?: CloudStatus | null;
  /** Kit 1.7.0: why other machines can't see this one ("not_paired", "key_rejected", ...). */
  remote_note?: string;
  /** Kit 1.8.0+: it updates itself from the app's repo (latest = newest it found). */
  kit?: { auto_update: boolean; latest: string | null; checked_at: number | null };
  log?: string[];
  /** Present from kit 1.1.0: what OG BOT's self-repair still needs. */
  self_repair?: { git: boolean; bun: boolean; token: boolean; clone: boolean; repo?: string };
};
/** What the OG SIGNAL ENGINE says about itself (its own status file, secrets left out). */
export type EngineLive = {
  at?: string;
  version?: string;
  paused?: boolean;
  scan?: unknown;
  watch?: unknown;
  ai?: { model?: string; ms?: number; ok?: boolean; source?: string; url?: string } | null;
  gpu?: { url?: string; model?: string; ok?: boolean } | null;
  host?: string;
};
/** needs_permission (kit 1.9.55+): Windows only lets an administrator see or start it on that PC. */
export type OgBotApp = { installed: boolean; running: boolean; keep_on: boolean; needs_permission?: boolean; live?: EngineLive | null };
export type OgBotApps = { supported: boolean; copier: OgBotApp; engine: OgBotApp };
export type DriveMode = "checking" | "local" | "remote" | "direct" | "none";
/** One of the owner's computers, reported on its own. */
export type MachineId = "intel" | "pocket";
export type Machine = {
  id: MachineId;
  label: string;
  /** Its drive server answers (here or remotely). */
  online: boolean | null;
  /** The studio is running on this computer. */
  here: boolean;
  /** RTX 5080 docked (Pocket 4 only). */
  gpu: boolean;
  lastSeen: string | null;
  /** Pocket 4 moving itself to E: (kit 1.9.1+), from the last heartbeat. */
  move?: MoveHome | null;
  /** How the studio reaches it: this computer, the home Wi-Fi (kit 1.9.7) or the internet. */
  via?: "here" | "wifi" | "internet" | null;
  /** Forge OFF (game mode) on it (kit 1.9.8). */
  forgeOff?: boolean;
  /** Beast-mode model download (kit 1.9.24), from the last heartbeat. */
  beast?: BeastPull | null;
};
/** `hardware.diag.beast_models` of a heartbeat: the beast-mode model download (kit 1.9.24). */
export type BeastPull = { model: string | null; ok: boolean; note?: string; have?: string[] };

/** One line for the beast-mode model download, or null once it's done (or never started). Pure + tested. */
export function beastNote(b: BeastPull | null | undefined): string | null {
  if (!b || b.ok) return null;
  const name = b.model ?? "the new model";
  if (b.note === "downloading") return `Downloading ${name} for beast mode (about ${/-vl/.test(name) ? 6 : 13} GB)…`;
  return `${name} for beast mode · ${b.note ?? "waiting"}`;
}
/** `hardware.diag.move_home` of a heartbeat (kit 1.9.3 adds MB progress within a file). */
export type MoveHome = {
  /** The drive letter it moves to (kit 1.9.12; older kits only moved to E:). */
  to?: string;
  stage: string;
  at: number;
  done?: number;
  of?: number;
  file?: string;
  mb?: number;
  file_mb?: number;
  mb_s?: number;
  error?: string;
};

/** One line for the Pocket's move to E:, or null when there's none. Pure + tested. */
export function moveNote(m: MoveHome | null | undefined, nowMs = Date.now()): string | null {
  if (!m?.stage) return null;
  const to = `${m.to ?? "E"}:`;
  if (m.stage === "failed") return `Move to ${to} stopped: ${m.error ?? "unknown error"}. It tries again at the next start.`;
  if (m.stage === "waiting") return `Move to ${to} waiting · ${m.error ?? "not enough space"}`;
  const quietMin = Math.floor((nowMs / 1000 - m.at) / 60);
  const stale = quietMin >= 20 ? ` · no news for ${quietMin >= 120 ? `${Math.floor(quietMin / 60)} h` : `${quietMin} min`}` : "";
  if (m.stage === "copying models" && m.of) {
    const file = `file ${(m.done ?? 0) + 1} of ${m.of}`;
    const mb =
      m.file_mb && m.mb !== undefined
        ? ` · ${(m.mb / 1024).toFixed(1)} of ${(m.file_mb / 1024).toFixed(1)} GB${m.mb_s ? ` at ${m.mb_s} MB/s` : ""}`
        : "";
    return `Moving to ${to} · copying models, ${file}${mb}${stale}`;
  }
  if (m.stage === "downloading AI models" && m.of)
    return `On ${to} · downloading AI models, ${(m.done ?? 0) + 1} of ${m.of}${m.file ? ` (${m.file})` : ""}${stale}`;
  return `Moving to ${to} · ${m.stage}${stale}`;
}
export type DriveLink = {
  mode: DriveMode;
  base: string | null;
  status: DriveStatus | null;
  message: string;
  /** Intel PC and Pocket 4, each on its own (the RTX 5080 is the Pocket's dock). */
  machines?: Machine[];
  /** The other machine that answered, so it can share the work (chat and code while the GPU renders). */
  helper?: { id: MachineId; base: string; remote: boolean; lan?: boolean } | null;
  /** The helper's installed models, when it's on the home Wi-Fi (quick jobs go there). */
  helperModels?: string[];
  /** Every machine that answered, with its address and report. */
  peers?: Peer[];
};
export type Peer = { id: MachineId; base: string; remote: boolean; status: DriveStatus; lan?: boolean };

export const MACHINE_LABEL: Record<MachineId, string> = {
  intel: "Intel PC",
  pocket: "Pocket 4",
};

/** Which computer a hardware report comes from: kit 1.4.0 says so, older kits by CPU. */
export function machineOf(hw: Partial<DriveHardware> | null | undefined): MachineId {
  if (hw?.machine === "intel" || hw?.machine === "pocket") return hw.machine;
  return /intel/i.test(String(hw?.cpu ?? "")) ? "intel" : "pocket";
}

const hasGpu = (hw: Partial<DriveHardware> | null | undefined) =>
  Boolean(hw && (hw.rtx5080 || hw.tier === "ultra"));

type Found = { id: MachineId; base: string; status: DriveStatus; here: boolean; lan?: boolean };
/** Reached over the internet (needs the D.EV sign-in); this computer and the home Wi-Fi relay don't. */
const viaInternet = (f: Pick<Found, "here" | "lan">) => !f.here && !f.lan;

/** Both machines' rows, offline unless found. Pure + tested. */
export function machinesFrom(
  found: Found[],
  seen: { id: MachineId; updated_at?: string; gpu: boolean; move?: MoveHome | null; beast?: BeastPull | null }[],
): Machine[] {
  return (["intel", "pocket"] as const).map((id) => {
    const f = found.find((x) => x.id === id);
    const last = seen
      .filter((x) => x.id === id)
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))[0];
    return {
      id,
      label: MACHINE_LABEL[id],
      online: Boolean(f),
      here: Boolean(f?.here),
      gpu: id === "pocket" && (f ? hasGpu(f.status.hardware) || f.status.tier === "ultra" : false),
      lastSeen: f ? null : (last?.updated_at ?? null),
      move: last?.move ?? null,
      beast: last?.beast ?? null,
      via: f ? (f.here ? "here" : f.lan ? "wifi" : "internet") : null,
      forgeOff: Boolean(f?.status.forge_off),
    };
  });
}

/**
 * The order work goes to. With the 5080 docked: the GPU machine first, then the Pocket 4, then the
 * Intel PC (the owner, 2026-12-16). Undocked: the always-on Intel PC is in charge, also when the studio is open on the
 * Pocket, which stays the fallback (the owner, 2026-12-26: "everything goes back to being intel in charge").
 * The first takes the work; the next ones are the helpers and failover, in this order. Pure + tested.
 */
export function offloadOrder(found: Found[]): Found[] {
  const gpu = (f: Found) => hasGpu(f.status.hardware) || f.status.tier === "ultra";
  const docked = found.some(gpu);
  const score = (f: Found) =>
    docked
      ? (gpu(f) ? 1000 : 0) + (f.id === "pocket" ? 10 : 0) + (f.id === "intel" ? 1 : 0)
      : (f.id === "intel" ? 100 : 0) + (f.here ? 1 : 0);
  return [...found].sort((a, b) => score(b) - score(a));
}

/**
 * Machines that can take AI work: not in Forge OFF (game mode). While THIS computer is in game mode, work only
 * goes to a machine on the home Wi-Fi (the owner, 2026-12-17: "only make that happen when on home network").
 * Pure + tested.
 */
export function usableForAi(found: Found[]): Found[] {
  const hereOff = found.some((f) => f.here && f.status.forge_off);
  return found.filter((f) => !f.status.forge_off && (!hereOff || f.lan));
}

export function pickBest(found: Found[]): Found | null {
  return offloadOrder(found)[0] ?? null;
}

// ── sharing the work: chat and code go to the Intel PC while the RTX 5080 renders ──
let gpuBusy = 0;
const busyListeners = new Set<() => void>();
/** Image Studio calls this around each render. Nested calls are counted. */
export function setGpuBusy(on: boolean) {
  gpuBusy = Math.max(0, gpuBusy + (on ? 1 : -1));
  busyListeners.forEach((l) => l());
}
export const isGpuBusy = () => gpuBusy > 0;
export function useGpuBusy() {
  return useSyncExternalStore(
    (l) => (busyListeners.add(l), () => busyListeners.delete(l)),
    isGpuBusy,
    () => false,
  );
}

/** The helper that takes chat and code while the GPU renders, or null. Pure + tested. */
export function shareTarget(l: Pick<DriveLink, "mode" | "base" | "status" | "helper">) {
  if (!(l.mode === "local" || l.mode === "remote") || !l.base || !l.helper) return null;
  const gpuHere = Boolean(l.status && (hasGpu(l.status.hardware) || l.status.tier === "ultra"));
  return gpuHere ? l.helper : null;
}

/**
 * Where an Ollama call should go right now: unchanged, unless the RTX 5080 is busy
 * rendering and the Intel PC is on, then the same call goes to the Intel PC. Pure + tested.
 */
export function shareUrl(url: string, l: Pick<DriveLink, "mode" | "base" | "status" | "helper">, busy: boolean): string | null {
  const h = shareTarget(l);
  if (!busy || !h || !l.base) return null;
  const from = `${l.base}/ollama/`;
  // Only generation calls move; model lists and pulls stay on the main machine.
  if (!url.startsWith(from) || !/\/api\/(chat|generate)(\?|$)/.test(url)) return null;
  return `${h.base}/ollama/${url.slice(from.length)}`;
}

// ── quick jobs to the Intel PC over the home Wi-Fi (kit 1.9.8) ───────────────────
/** Model size in billions from its tag ("qwen3:4b" → 4), or null. */
export function paramsB(tag: string): number | null {
  const m = tag.toLowerCase().match(/:(\d+(?:\.\d+)?)b\b/);
  return m ? Number(m[1]) : null;
}
export const QUICK_MAX_B = 4;
const norm = (t: string) => (t.includes(":") ? t : `${t}:latest`);
export { swapModel };

/**
 * Where a chat call goes when the other machine is on the home Wi-Fi: small models (routing, Enhance, short
 * chat) go to it when it has the model, and so does any call while this machine is already busy with one.
 * Heavy models stay put. Only ever to the Intel PC: with it in charge, the Pocket is only the fallback. Never over the
 * internet. Pure + tested.
 */
export function quickShareUrl(
  url: string,
  model: string | null,
  l: Pick<DriveLink, "mode" | "base" | "helper" | "helperModels">,
  mainBusy: boolean,
): string | null {
  if (!(l.mode === "local" || l.mode === "remote") || !l.base || !l.helper?.lan || l.helper.id !== "intel" || !l.helperModels?.length || !model)
    return null;
  if (l.helper.base === l.base) return null;
  const from = `${l.base}/ollama/`;
  if (!url.startsWith(from) || !/\/api\/(chat|generate)(\?|$)/.test(url)) return null;
  if (!l.helperModels.some((m) => norm(m) === norm(model))) return null;
  const b = paramsB(model);
  const small = b !== null && b <= QUICK_MAX_B;
  return small || mainBusy ? `${l.helper.base}/ollama/${url.slice(from.length)}` : null;
}

/** AI calls running on the main machine right now (with a 5-minute safety expiry). */
const running = new Map<number, number>();
let runSeq = 0;
const mainBusy = () => {
  const now = Date.now();
  for (const [k, t] of running) if (now - t > 300_000) running.delete(k);
  return running.size > 0;
};
function modelOf(init?: RequestInit): string | null {
  if (typeof init?.body !== "string") return null;
  try {
    const m = (JSON.parse(init.body) as { model?: unknown }).model;
    return typeof m === "string" ? m : null;
  } catch {
    return null;
  }
}
/** Count a call as running until its answer has been read to the end (or it fails). */
function tracked(res: Response, done: () => void): Response {
  if (!res.body) {
    done();
    return res;
  }
  const body = res.body.pipeThrough(
    new TransformStream({
      flush() {
        done();
      },
    }),
  );
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

/** What the server renders (and the first client paint must match). */
const INITIAL_LINK: DriveLink = {
  mode: "checking",
  base: null,
  status: null,
  message: "Looking for your drive…",
};
let link: DriveLink = INITIAL_LINK;
const listeners = new Set<() => void>();
function set(next: DriveLink): DriveLink {
  link = next;
  setAutoCap(next.status?.hardware?.max_params_b);
  applyRoutes(next);
  listeners.forEach((l) => l());
  return next;
}

async function getJSON<T>(
  url: string,
  headers: Record<string, string> = {},
  ms = 4000,
): Promise<T> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const res = await origFetch()(url, { headers, signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(t);
  }
}

async function accessToken(): Promise<string | null> {
  if (!supabase) return null;
  try {
    return (await supabase.auth.getSession()).data.session?.access_token ?? null;
  } catch {
    return null;
  }
}

/** Is this connector address one we manage automatically (vs. something the user typed)? */
export function isManagedUrl(u: string | undefined): boolean {
  return (
    !u ||
    /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(u) ||
    /^https:\/\/[a-z0-9-]+\.trycloudflare\.com(\/|$)/.test(u)
  );
}

/** Where Ollama / ComfyUI calls should go for a given link. Pure + tested. */
export function routesFor(l: Pick<DriveLink, "mode" | "base">): {
  ollama: string;
  comfyui: string;
} {
  if ((l.mode === "local" || l.mode === "remote") && l.base)
    return { ollama: `${l.base}/ollama`, comfyui: `${l.base}/comfy` };
  return { ollama: LOCAL_OLLAMA, comfyui: LOCAL_COMFY };
}

function applyRoutes(l: DriveLink) {
  if (l.mode === "checking") return;
  const r = routesFor(l);
  for (const kind of ["ollama", "comfyui"] as const) {
    const cur = connectors.configOf(kind)["baseUrl"];
    if (isManagedUrl(cur) && cur !== r[kind]) connectors.setField(kind, "baseUrl", r[kind]);
  }
  // The drive (or a plain local Ollama) is there: switch the engines on so every tool
  // (Build chat, Create, Image/Music/Video) uses OG BOT on the drive, not the offline fallback.
  if (l.mode === "local" || l.mode === "remote") {
    for (const kind of ["ollama", "comfyui"] as const)
      if (!connectors.isEnabled(kind)) connectors.toggle(kind, true);
  } else if (l.mode === "direct" && !connectors.isEnabled("ollama"))
    connectors.toggle("ollama", true);
}

export const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 60
    ? `${m} min ago`
    : m < 2880
      ? `${Math.round(m / 60)} h ago`
      : `${Math.round(m / 1440)} days ago`;
};

export async function resolveDrive(): Promise<DriveLink> {
  const found: Found[] = [];
  const seen: { id: MachineId; updated_at?: string; gpu: boolean; move?: MoveHome | null; beast?: BeastPull | null }[] = [];
  // 1. The drive server on this computer.
  let here: DriveStatus | null = null;
  try {
    here = await getJSON<DriveStatus>(`${LOCAL_DRIVE}/og/status`, {}, 2500);
    found.push({ id: machineOf(here.hardware), base: LOCAL_DRIVE, status: here, here: true });
  } catch {
    /* not here */
  }
  // 1b. The other machine over the home Wi-Fi, through this computer's drive server (kit 1.9.7). It comes
  //     first, so the machines keep working together with no internet.
  if (here) {
    try {
      const lan = await getJSON<LanInfo>(`${LOCAL_DRIVE}/og/lan`, {}, 2500);
      await Promise.all(
        lan.peers
          .filter((p) => p.trusted)
          .map(async (p) => {
            const base = `${LOCAL_DRIVE}/lan/${p.id}`;
            try {
              const s = await getJSON<DriveStatus>(`${base}/og/status`, {}, 5000);
              const sid = machineOf(s.hardware);
              if (!found.some((f) => f.id === sid)) found.push({ id: sid, base, status: s, here: false, lan: true });
            } catch {
              /* heard on the Wi-Fi but not answering: the internet link is tried next */
            }
          }),
      );
    } catch {
      /* kit older than 1.9.7 */
    }
  }
  // 2. Every machine that has registered (Intel PC, Pocket 4), checked side by side.
  const token = await accessToken();
  if (supabase && token) {
    try {
      const { data } = await supabase.from("drive_endpoints").select("url,updated_at,hardware");
      const rows = (data ?? []) as {
        url?: string;
        updated_at?: string;
        hardware?: DriveHardware;
      }[];
      await Promise.all(
        rows.map(async (row) => {
          const id = machineOf(row.hardware);
          if (row.updated_at)
            seen.push({
              id,
              updated_at: row.updated_at,
              gpu: hasGpu(row.hardware),
              move: (row.hardware as { diag?: { move_home?: MoveHome | null } } | undefined)?.diag?.move_home ?? null,
              beast: (row.hardware as { diag?: { beast_models?: BeastPull | null } } | undefined)?.diag?.beast_models ?? null,
            });
          if (!row.url || (here && row.url === here.public_url)) return;
          if (found.some((f) => f.id === id && f.lan)) return; // already linked over the home Wi-Fi
          try {
            const s = await getJSON<DriveStatus>(
              `${row.url}/og/status`,
              { Authorization: `Bearer ${token}` },
              8000,
            );
            const sid = machineOf(s.hardware);
            if (!found.some((f) => f.id === sid))
              found.push({ id: sid, base: row.url, status: s, here: false });
          } catch {
            /* that machine is off */
          }
        }),
      );
    } catch {
      /* offline or not allowed */
    }
  }
  const machines = machinesFrom(found, seen);
  const order = offloadOrder(usableForAi(found));
  const best = order[0] ?? null;
  const other = order[1]; // next in the offload order: chat and code while the GPU renders, and failover
  const helper = other
    ? { id: other.id, base: other.base, remote: viaInternet(other), ...(other.lan ? { lan: true } : {}) }
    : null;
  let helperModels: string[] | undefined;
  if (other?.lan) {
    try {
      const t = await getJSON<{ models?: { name?: string }[] }>(`${other.base}/ollama/api/tags`, {}, 4000);
      helperModels = (t.models ?? []).map((m) => String(m.name ?? "")).filter(Boolean);
    } catch {
      /* it answers status but not models yet */
    }
  }
  const peers: Peer[] = found.map((f) => ({
    id: f.id,
    base: f.base,
    remote: viaInternet(f),
    status: f.status,
    ...(f.lan ? { lan: true } : {}),
  }));
  if (token && found.length > 1) void linkHomeWifi(found);
  if (best) {
    const where = best.here ? "this computer" : MACHINE_LABEL[best.id];
    return set({
      mode: best.here ? "local" : "remote",
      base: best.base,
      status: best.status,
      message: `AI running on ${where}${best.id === "pocket" && machines[1]!.gpu ? " + RTX 5080" : ""}`,
      machines,
      helper,
      peers,
      ...(helperModels ? { helperModels } : {}),
    });
  }
  if (here?.forge_off)
    return set({
      mode: "none",
      base: null,
      status: null,
      message: "Forge is off on this computer (game mode). The Intel PC isn't on the home Wi-Fi right now.",
      machines,
      peers,
    });
  // 3. Plain local Ollama without the drive server.
  try {
    await getJSON(`${LOCAL_OLLAMA}/api/tags`, {}, 2500);
    return set({
      mode: "direct",
      base: null,
      status: null,
      message: "Local Ollama (drive server not running)",
      machines,
      peers,
    });
  } catch {
    /* nothing */
  }
  return set({
    mode: "none",
    base: null,
    status: null,
    message: token
      ? "Intel PC and Pocket 4 both offline: turn one on"
      : "Not found here. Sign in as D.EV to reach your machines remotely",
    machines,
    peers,
  });
}

// ── home Wi-Fi link (kit 1.9.7) ──────────────────────────────────────────────
export type LanInfo = {
  id: string;
  port: number;
  trusted: string[];
  peers: { id: string; ip: string; kit: string; age_s: number; trusted: boolean }[];
};

/**
 * Which machine still needs which machine's home key: `to` must learn `from`'s key. Pure + tested.
 * Only machines reached directly (here or over the internet) can hand out their key.
 */
export function lanTrustPlan(
  infos: { id: string; trusted: string[]; canGiveKey: boolean }[],
): { from: string; to: string }[] {
  const plan: { from: string; to: string }[] = [];
  for (const to of infos)
    for (const from of infos)
      if (from.id !== to.id && from.canGiveKey && !to.trusted.includes(from.id)) plan.push({ from: from.id, to: to.id });
  return plan;
}

let linking = false;
/**
 * While online and signed in, swap the machines' home keys once, so they reach each other over the
 * home Wi-Fi from then on, internet or not. After one side knows the other's key, the machines finish
 * the swap between themselves.
 */
async function linkHomeWifi(found: Found[]) {
  if (linking) return;
  linking = true;
  try {
    const infos = (
      await Promise.all(
        found.map(async (f) => {
          try {
            const r = await fetchWithAuth(`${f.base}/og/lan`, undefined, viaInternet(f));
            if (!r.ok) return null;
            const i = (await r.json()) as LanInfo;
            return { f, id: i.id, trusted: i.trusted ?? [], canGiveKey: !f.lan };
          } catch {
            return null;
          }
        }),
      )
    ).filter((x): x is NonNullable<typeof x> => Boolean(x));
    for (const step of lanTrustPlan(infos)) {
      const from = infos.find((i) => i.id === step.from)!.f;
      const to = infos.find((i) => i.id === step.to)!.f;
      try {
        const k = await fetchWithAuth(`${from.base}/og/lan/key`, undefined, viaInternet(from));
        if (!k.ok) continue;
        const { id, key, ips } = (await k.json()) as { id: string; key: string; ips?: string[] };
        await fetchWithAuth(
          `${to.base}/og/lan/trust`,
          { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, key, ips }) },
          viaInternet(to),
        );
      } catch {
        /* next time */
      }
    }
  } finally {
    linking = false;
  }
}

// ── auth header for remote calls (so every tool works unchanged) ────────────
let original: typeof fetch | null = null;
const origFetch = () => original ?? globalThis.fetch.bind(globalThis);

export function installDriveFetch() {
  if (original || typeof window === "undefined") return;
  original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    // The RTX 5080 is rendering: chat and code run on the Intel PC at the same time.
    const shared = typeof input === "string" || input instanceof URL ? shareUrl(url, link, isGpuBusy()) : null;
    if (shared && link.helper) {
      try {
        const headers = new Headers(init?.headers);
        if (link.helper.remote) {
          const token = await accessToken();
          if (token) headers.set("Authorization", `Bearer ${token}`);
        }
        const res = await original!(shared, { ...init, headers });
        // The Intel PC doesn't have that model (404) or is struggling: use the main machine.
        if (res.ok) return res;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e;
      }
    }
    // Quick jobs (small models), or anything while this machine is busy, run on the Intel PC over the home Wi-Fi.
    const quick =
      typeof input === "string" || input instanceof URL ? quickShareUrl(url, modelOf(init), link, mainBusy()) : null;
    if (quick) {
      try {
        const res = await original!(quick, init);
        if (res.ok) return res;
      } catch (e) {
        if (e instanceof DOMException && e.name === "AbortError") throw e;
      }
    }
    const isGen = Boolean(link.base) && url.startsWith(`${link.base}/ollama/`) && /\/api\/(chat|generate)(\?|$)/.test(url);
    // Nothing relies on one machine: if the one in use stops answering, the same AI call
    // goes to the other machine and the studio re-checks which machines are on.
    const backup = typeof input === "string" || input instanceof URL ? failoverUrl(url, link) : null;
    const id = ++runSeq;
    if (isGen) running.set(id, Date.now());
    const done = () => running.delete(id);
    try {
      let res = await sendMain(input, init);
      if (isGen && res.status === 404) {
        // The PC in charge changed and it hasn't got that model: ask for its closest one.
        const again = await otherModel({ url, remote: link.mode === "remote" }, init, [], link.status?.hardware?.max_params_b);
        if (again !== init) res = await sendMain(input, again);
      }
      if (!backup || ![502, 503, 504].includes(res.status)) return isGen ? tracked(res, done) : res;
      done();
    } catch (e) {
      done();
      if (!backup || (e instanceof DOMException && e.name === "AbortError")) throw e;
    }
    const cap = link.peers?.find((p) => p.id === link.helper?.id)?.status.hardware?.max_params_b;
    const there = link.helperModels;
    void resolveDrive();
    return fetchWithAuth(backup.url, await otherModel(backup, init, there, cap), backup.remote);
  };
}

/**
 * A machine may not have the model the call asked for (the Intel PC keeps only small models), so a call that ends up there
 * asks for its closest model instead of failing with "model not found".
 */
async function otherModel(to: { url: string; remote: boolean }, init: RequestInit | undefined, there?: string[], cap?: number): Promise<RequestInit | undefined> {
  const model = modelOf(init);
  if (!model || !/\/api\/(chat|generate)(\?|$)/.test(to.url)) return init;
  if (!there?.length) {
    try {
      const tags = to.url.replace(/\/api\/(chat|generate).*$/, "/api/tags");
      const r = await fetchWithAuth(tags, { signal: AbortSignal.timeout(4000) }, to.remote);
      there = r.ok ? ((await r.json()) as { models?: { name?: string }[] }).models?.map((m) => String(m.name ?? "")).filter(Boolean) : [];
    } catch {
      return init;
    }
  }
  const swap = swapModel(model, there ?? [], cap || MAX_PARAMS_B);
  if (!swap || swap === model) return init;
  try {
    return { ...init, body: JSON.stringify({ ...(JSON.parse(init!.body as string) as object), model: swap }) };
  } catch {
    return init;
  }
}

/**
 * A chat call that still works when the computer that answers doesn't have the chosen model (the Pocket and the Intel PC
 * keep different models): it asks that computer which models it has and tries once more with the closest one.
 */
export async function streamOllamaAnyModel(o: Parameters<typeof streamOllama>[0]): Promise<string> {
  try {
    return await streamOllama(o);
  } catch (e) {
    if (!(e instanceof Error) || !e.message.includes("isn't on the computer that answered")) throw e;
    const swap = swapModel(o.model, await listOllama(o.baseUrl, AbortSignal.timeout(8000)).catch(() => []));
    if (!swap || swap === o.model) throw e;
    return streamOllama({ ...o, model: swap });
  }
}

async function sendMain(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (link.mode === "remote" && link.base && url.startsWith(link.base)) {
    const token = await accessToken();
    if (token) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      headers.set("Authorization", `Bearer ${token}`);
      return original!(input, { ...init, headers });
    }
  }
  return original!(input, init);
}

/**
 * The other machine to retry an AI call on when the one in use is off or not answering.
 * Only Ollama calls move (images need the RTX 5080). Pure + tested.
 */
export function failoverUrl(
  url: string,
  l: Pick<DriveLink, "mode" | "base" | "helper">,
): { url: string; remote: boolean } | null {
  if (!(l.mode === "local" || l.mode === "remote") || !l.base || !l.helper) return null;
  const from = `${l.base}/ollama/`;
  if (!url.startsWith(from)) return null;
  return { url: `${l.helper.base}/ollama/${url.slice(from.length)}`, remote: l.helper.remote };
}

async function fetchWithAuth(url: string, init: RequestInit | undefined, remote: boolean) {
  const headers = new Headers(init?.headers);
  if (remote) {
    const token = await accessToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);
  }
  return origFetch()(url, { ...init, headers });
}

/** Call one machine's drive server (signed in when it's reached over the internet). */
export function peerFetch(peer: Pick<Peer, "base" | "remote">, path: string, init?: RequestInit) {
  return fetchWithAuth(`${peer.base}${path}`, init, peer.remote);
}

/** `fetch` for one machine's full addresses, signed in the same way. */
export const fetchFor = (peer: Pick<Peer, "remote">) => ((url: string, init?: RequestInit) => fetchWithAuth(url, init, peer.remote)) as typeof fetch;

/** What other machines need to see this one, in plain words (null when it's fine). */
export function visibilityProblem(s: DriveStatus | null | undefined): string | null {
  if (!s || s.registered) return null;
  if (!s.online) return "This computer is offline, so your other machines can't reach it.";
  switch (s.remote_note) {
    case "key_rejected":
      return "Its pairing key was replaced (another machine was paired after it), so your other machines can't see it.";
    case "not_paired":
      return "This computer isn't paired, so your other machines can't see it.";
    case "register_failed":
      return "It couldn't tell your other machines where it is. It retries on its own.";
    case undefined:
      return "Your other machines can't see this computer. Run the 1-click setup on it to update the kit, then press Pair here.";
    default:
      return s.public_url ? null : "Opening its secure link… (takes up to a minute)";
  }
}

/** One click: give THIS computer its own pairing key and hand it to its drive server. */
export async function pairThisComputer(
  machine: MachineId,
): Promise<{ ok: boolean; message: string; needsGoogle?: boolean }> {
  const r = await driveLink.pair(machine);
  if (!r.ok) return { ok: false, message: r.message, ...(r.needsGoogle ? { needsGoogle: true } : {}) };
  try {
    const res = await origFetch()(`${LOCAL_DRIVE}/og/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ drive_key: r.key }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    return { ok: false, message: "This computer's kit is too old to pair in one click: run the 1-click setup, then press this again." };
  }
  // Re-check until the other machines can see it (the drive registers within a few seconds).
  for (const ms of [3000, 8000, 15000, 30000]) setTimeout(() => void resolveDrive(), ms);
  return { ok: true, message: `${MACHINE_LABEL[machine]} paired. Your other machines see it within a minute.` };
}

let started = false;
/** Start once per page: find the drive now, then every 30 s and whenever the network changes. */
export function startDriveLink() {
  if (started || typeof window === "undefined") return;
  started = true;
  installDriveFetch();
  void resolveDrive();
  setInterval(() => void resolveDrive(), 30_000);
  window.addEventListener("online", () => void resolveDrive());
  supabase?.auth.onAuthStateChange(() => void resolveDrive());
}

export const driveLink = {
  get: () => link,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** Make a new pairing key (D.EV only) for the drive's og-drive.json. */
  async pair(machine?: MachineId): Promise<
    { ok: true; key: string } | { ok: false; message: string; needsGoogle?: boolean }
  > {
    if (!supabase) return { ok: false, message: "Sign-in backend not configured" };
    // Pairing writes to the database, so it needs a real Google session (the offline
    // dev code only unlocks the screens on this device).
    if (!(await accessToken()))
      return {
        ok: false,
        needsGoogle: true,
        message:
          "Pairing needs your D.EV Google sign-in (the offline code can't pair). Sign in with Google, then press Pair again.",
      };
    // Each machine has its own key, so pairing one never cancels the other.
    const { data, error } = machine
      ? await supabase.rpc("create_drive_key", { p_machine: machine })
      : await supabase.rpc("create_drive_key");
    if (error || typeof data !== "string")
      return { ok: false, message: error?.message ?? "Sign in with a D.EV Google account first" };
    return { ok: true, key: data };
  },
};

export function useDriveLink() {
  // Server snapshot is fixed, so hydration never sees an already-resolved drive state.
  return useSyncExternalStore(driveLink.subscribe, driveLink.get, () => INITIAL_LINK);
}

/**
 * Opening a screen switches the models over before the first request (kit 1.8.9+):
 * "image" unloads the chat model from the docked GPU, "chat" drops idle image models and
 * loads the chat model. Older kits answer 404, which is fine: nothing changes.
 */
export function prepareEngine(kind: "image" | "chat"): Promise<void> {
  const l = link;
  if ((l.mode !== "local" && l.mode !== "remote") || !l.base) return Promise.resolve();
  return fetch(`${l.base}/og/engine/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ for: kind }),
  }).then(() => {}, () => {});
}
