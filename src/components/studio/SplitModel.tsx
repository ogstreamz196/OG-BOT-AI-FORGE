import { useEffect, useState } from "react";
import { Btn } from "./ui";
import { cn } from "@/lib/utils";
import {
  MACHINE_LABEL,
  pairThisComputer,
  peerFetch,
  resolveDrive,
  setSplitInUse,
  useDriveLink,
  useSplitInUse,
  visibilityProblem,
  type DriveLink,
  type Peer,
  type SplitState,
} from "@/lib/drive-link";

/** Best models to split: bigger than the 16 GB card holds alone. */
export const SPLIT_PICKS = [
  { model: "qwen2.5-coder:32b", note: "Best coder that needs both machines (about 20 GB)" },
  { model: "qwen2.5:32b", note: "Big all-round chat model (about 20 GB)" },
] as const;

const gpuOf = (p: Peer) => p.status.tier === "ultra" || Boolean(p.status.hardware?.rtx5080);

/** Which machine holds the model (the RTX 5080 one) and which lends RAM. Pure + tested. */
export function splitPlan(l: Pick<DriveLink, "peers">): { main: Peer; helper: Peer } | { problem: string } {
  const peers = l.peers ?? [];
  const main = peers.find(gpuOf);
  if (!main) return { problem: "Dock the Pocket 4 to the RTX 5080 first: it holds most of the model." };
  const helper = peers.find((p) => p !== main);
  if (!helper) return { problem: "Turn on the Intel PC too (with OG BOT running) so it can lend its RAM." };
  if (!main.status.split || !helper.status.hardware?.lan_ip)
    return { problem: "Both machines need drive kit 1.7.0: run the 1-click setup on each." };
  return { main, helper };
}

/** "Fix it" row when other machines can't see this computer. */
export function PairThisComputer() {
  const d = useDriveLink();
  const here = d.peers?.find((p) => !p.remote);
  const problem = visibilityProblem(here?.status);
  const [msg, setMsg] = useState<string | null>(null);
  if (!here || !problem) return null;
  const fixable = here.status.remote_note === "not_paired" || here.status.remote_note === "key_rejected";
  return (
    <div className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground/90">
      <p>
        <b>{MACHINE_LABEL[here.id]}:</b> {problem}
      </p>
      {fixable && (
        <Btn className="mt-2" onClick={() => void pairThisComputer(here.id).then((r) => setMsg(r.message))}>
          Pair this computer (1 click)
        </Btn>
      )}
      {msg && <p className="mt-1 text-[11px]">{msg}</p>}
    </div>
  );
}

const call = async (p: Peer, path: string, body?: unknown) => {
  const res = await peerFetch(p, path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string } & Record<string, unknown>;
  if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
};

/** Experimental: one model across the RTX 5080 and the Intel PC's RAM (llama.cpp RPC). */
export function SplitModel() {
  const d = useDriveLink();
  const use = useSplitInUse();
  const plan = splitPlan(d);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState<string>(SPLIT_PICKS[0].model);
  const [live, setLive] = useState<SplitState | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const main = "main" in plan ? plan.main : null;
  const helper = "helper" in plan ? plan.helper : null;
  const st = live ?? main?.status.split ?? null;

  useEffect(() => {
    if (!main) return;
    void call(main, "/ollama/api/tags")
      .then((j) => setModels(((j["models"] as { name: string }[] | undefined) ?? []).map((m) => m.name)))
      .catch(() => {});
  }, [main?.base]); // eslint-disable-line react-hooks/exhaustive-deps

  // Follow loading live (it can take minutes over Wi-Fi).
  useEffect(() => {
    if (!main || st?.phase !== "loading") return;
    const t = setInterval(() => {
      void call(main, "/og/split")
        .then((j) => {
          setLive(j as unknown as SplitState);
          if ((j as unknown as SplitState).phase !== "loading") void resolveDrive();
        })
        .catch(() => {});
    }, 3000);
    return () => clearInterval(t);
  }, [main?.base, st?.phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const have = models.includes(model) || models.includes(`${model}:latest`);

  const start = async () => {
    if (!main || !helper) return;
    setBusy(true);
    setMsg("Asking the Intel PC to lend its RAM…");
    try {
      const h = await call(helper, "/og/split/helper", { on: true, tag: main.status.split?.tag ?? null });
      if (!h.ok) throw new Error(h.error ?? "The Intel PC said no");
      setMsg("Loading the model across both machines…");
      const r = await call(main, "/og/split/start", { model, helpers: [`${String(h["host"])}:${String(h["port"])}`] });
      if (!r.ok) throw new Error(r.error ?? "Couldn't start");
      setLive({ ...(main.status.split as SplitState), role: "main", phase: "loading", model, error: null });
      setMsg(null);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Couldn't start the split");
    } finally {
      setBusy(false);
    }
  };
  const stop = async () => {
    if (!main) return;
    setBusy(true);
    try {
      await call(main, "/og/split/stop", {});
      if (helper) await call(helper, "/og/split/helper", { on: false }).catch(() => {});
      setSplitInUse(false);
      setLive(null);
      void resolveDrive();
    } finally {
      setBusy(false);
    }
  };
  const pull = async () => {
    if (!main) return;
    setBusy(true);
    setMsg(`Downloading ${model} on the ${MACHINE_LABEL[main.id]} (about 20 GB, this takes a while)…`);
    try {
      const res = await peerFetch(main, "/ollama/api/pull", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-OG-Split": "1" },
        body: JSON.stringify({ model, stream: false }),
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      setModels((m) => [...m, model]);
      setMsg("Downloaded. Press Start.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Download failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded border border-border bg-card px-3 py-3 text-xs" aria-label="Split one model">
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-foreground">Split one big model across both machines</span>
        <span className="rounded bg-warning/15 px-1.5 py-0.5 text-[9px] font-semibold uppercase text-warning">experimental</span>
      </div>
      <p className="text-muted-foreground">
        For models too big for the RTX 5080 alone (like a 32B coder): most of it runs on the 5080, the rest in the
        Intel PC&apos;s spare RAM over your home network. Slower than one machine: use a network cable if you can,
        and only on your home network. The first time, Windows on the Intel PC asks to allow rpc-server: press Allow.
      </p>
      {"problem" in plan ? (
        <p className="text-warning">{plan.problem}</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            Holds the model: <span className="text-foreground">{MACHINE_LABEL[plan.main.id]} + RTX 5080</span> · lends
            RAM: <span className="text-foreground">{MACHINE_LABEL[plan.helper.id]}</span> ({plan.helper.status.hardware.lan_ip})
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Model to split"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              disabled={st?.phase === "loading" || st?.phase === "running"}
              className="rounded border border-input bg-background px-2 py-1.5 text-xs"
            >
              {[...new Set([...SPLIT_PICKS.map((p) => p.model), ...models])].map((m) => (
                <option key={m} value={m}>
                  {m}
                  {SPLIT_PICKS.find((p) => p.model === m) ? ` · ${SPLIT_PICKS.find((p) => p.model === m)!.note}` : ""}
                </option>
              ))}
            </select>
            {st?.phase === "running" || st?.phase === "loading" ? (
              <Btn variant="ghost" disabled={busy} onClick={() => void stop()}>
                Stop
              </Btn>
            ) : have ? (
              <Btn disabled={busy} onClick={() => void start()}>
                Start
              </Btn>
            ) : (
              <Btn disabled={busy} onClick={() => void pull()}>
                Get {model}
              </Btn>
            )}
          </div>
          {st && st.phase !== "off" && (
            <p
              role="status"
              className={cn(st.phase === "error" ? "text-destructive" : st.phase === "running" ? "text-success" : "text-foreground")}
            >
              {st.phase === "loading"
                ? `Loading ${st.model ?? model} across both machines… (a few minutes the first time)`
                : st.phase === "running"
                  ? `${st.model} is running across both machines.`
                  : st.error}
            </p>
          )}
          {st?.phase === "running" && (
            <label className="flex items-center gap-2 text-foreground">
              <input type="checkbox" checked={use} onChange={(e) => setSplitInUse(e.target.checked)} />
              Use it for chat and code (instead of the normal model)
            </label>
          )}
        </>
      )}
      {msg && <p className="text-[11px] text-muted-foreground">{msg}</p>}
    </div>
  );
}
