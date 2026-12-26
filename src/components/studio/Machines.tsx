import { Cpu, Laptop, Monitor } from "lucide-react";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";
import { Btn } from "./ui";
import { useJobQueue } from "./QueueList";
import { brainOf, CLOUD_NAME, cloudCtx, WAITS, workerPeer, type CloudCtx } from "@/lib/brain";
import type { CloudWho, WorkerView, WorkKind } from "@/lib/brain-types";
import { setCloudOn } from "@/lib/cloud-ai";
import { plannerPeer } from "@/lib/planner";
import kitVersionJson from "../../../scripts/kit-version.json?raw";
import {
  ago,
  MACHINE_LABEL,
  moveNote,
  beastNote,
  pairThisComputer,
  peerFetch,
  resolveDrive,
  shareTarget,
  useDriveLink,
  useGpuBusy,
  visibilityProblem,
  type Machine,
  type OgBotApp,
  type OgBotApps,
  type EngineLive,
  type Peer,
} from "@/lib/drive-link";

const OFF: Machine[] = (["intel", "pocket"] as const).map((id) => ({
  id,
  label: MACHINE_LABEL[id],
  online: null,
  here: false,
  gpu: false,
  lastSeen: null,
}));

/** The three setups, each on its own: Intel PC, Pocket 4, and the RTX 5080 (Pocket's dock). */
export function machineRows(machines: Machine[] | undefined) {
  const [intel, pocket] = machines ?? OFF;
  return [
    {
      key: "intel",
      label: "Intel PC",
      on: intel!.online,
      here: intel!.here,
      lastSeen: intel!.lastSeen,
      via: intel!.via ?? null,
      forgeOff: Boolean(intel!.forgeOff),
    },
    {
      key: "pocket",
      label: "Pocket 4",
      on: pocket!.online,
      here: pocket!.here,
      lastSeen: pocket!.lastSeen,
      via: pocket!.via ?? null,
      forgeOff: Boolean(pocket!.forgeOff),
    },
    {
      key: "gpu",
      label: "RTX 5080",
      on: pocket!.online ? pocket!.gpu : pocket!.online === null ? null : false,
      here: false,
      lastSeen: null,
      via: null as Machine["via"],
      forgeOff: false,
    },
  ];
}

const dot = (on: boolean | null) =>
  on === null ? "bg-muted-foreground animate-pulse" : on ? "bg-success" : "bg-destructive/70";

/** Compact dots for the top bar. */
export function MachineDots() {
  const d = useDriveLink();
  return (
    <span className="flex items-center gap-1.5">
      {machineRows(d.machines).map((r) => (
        <span key={r.key} className="flex items-center gap-1 whitespace-nowrap">
          <span className={cn("h-2 w-2 shrink-0 rounded-full", dot(r.on))} aria-hidden />
          <span className="hidden md:inline">
            {r.key === "gpu"
              ? r.on
                ? "5080 BEAST"
                : "5080"
              : r.key === "intel"
                ? "Intel"
                : "Pocket"}
          </span>
        </span>
      ))}
      {d.mode === "direct" && (
        <span
          className="flex items-center gap-1 whitespace-nowrap text-warning"
          title="Ollama is running on this computer, but not the OG-BOT kit, so it can't say which machine it is. Run the 1-click setup on it."
        >
          <span className="h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
          <span className="hidden md:inline">This PC · update kit</span>
        </span>
      )}
    </span>
  );
}

/** Full list: one row per setup with what it means. */
export function MachineList() {
  const d = useDriveLink();
  const busy = useGpuBusy();
  const sharing = shareTarget(d);
  const moveLine = moveNote(d.machines?.find((m) => m.id === "pocket")?.move);
  const beastLine = beastNote(d.machines?.find((m) => m.id === "pocket")?.beast);
  return (
    <ul className="grid min-w-0 gap-3 md:grid-cols-3" aria-label="Your machines">
      {d.mode === "direct" && (
        <li className="rounded-xl border border-warning/50 bg-warning/10 p-3 text-xs leading-relaxed text-foreground/90 md:col-span-3">
          This computer has Ollama running but not the OG-BOT kit, so it can&apos;t tell which
          machine it is. Run the 1-click setup on it (D docked, T on its own).
        </li>
      )}
      {machineRows(d.machines).map((r) => (
        <li
          key={r.key}
          className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card/75 p-4 text-sm"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2 font-semibold text-foreground">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-primary/20 bg-primary/10 text-primary" aria-hidden>
              {r.key === "intel" ? <Cpu className="h-5 w-5" /> : r.key === "pocket" ? <Laptop className="h-5 w-5" /> : <Monitor className="h-5 w-5" />}
            </span>
            {r.label}
            <span className={cn("ml-auto h-2.5 w-2.5 shrink-0 rounded-full", dot(r.on))} aria-hidden />
            {r.here && (
              <span className="rounded bg-primary/20 px-1.5 text-[10px] text-primary">
                this one
              </span>
            )}
          </span>
          <span className="min-w-0 break-words border-t border-border/70 pt-3 text-xs leading-relaxed text-muted-foreground">
            {r.on === null
              ? "checking…"
              : r.on && r.forgeOff
                ? (() => {
                    const peer = d.peers?.find((p) => p.id === r.key);
                    return peer ? forgeStatePresentation(peer.status).label : "Forge off · game mode";
                  })()
                : r.on
                ? r.key === "gpu"
                  ? "docked · BEAST MODE (High performance, 32k context, images & video on)"
                  : r.key === "intel" && sharing
                    ? busy
                      ? "on · running chat & code while the 5080 renders"
                      : "on · takes chat & code while the 5080 renders"
                    : r.via === "wifi"
                      ? "on · over home Wi-Fi"
                      : r.via === "internet"
                        ? "on · over the internet"
                        : "on"
                : r.key === "gpu"
                  ? "not docked"
                  : r.lastSeen
                    ? Date.now() - new Date(r.lastSeen).getTime() < 7 * 60_000
                      ? // It checks in every 5 minutes (kit 1.8.4+), so it's on: its address is still reaching DNS.
                        "connecting · on, but its new address takes a few minutes to reach this device"
                      : `off · last on ${ago(r.lastSeen)}`
                    : r.key === "gpu"
                      ? "off"
                      : "not seen yet · open Settings on it and press Pair this computer"}
          </span>
        </li>
      ))}
      {moveLine && (
        <li className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs leading-relaxed text-foreground/90 md:col-span-3">
          <span className="font-medium">Pocket 4:</span> {moveLine}
        </li>
      )}
      {beastLine && (
        <li className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs leading-relaxed text-foreground/90 md:col-span-3">
          <span className="font-medium">Pocket 4:</span> {beastLine}
        </li>
      )}
    </ul>
  );
}

const DOING: Record<WorkKind, string> = { sort: "sorting a request", title: "writing a title", prompt: "writing a picture prompt", alt: "describing a picture", text: "a short text", json: "sorting out details" };

/** What the Intel is doing for the PC in charge. Pure + tested. */
export function workerLine(w: WorkerView | null | undefined): string {
  if (!w) return "Not taking small jobs yet. It starts by itself after its next update.";
  const more = [w.waiting ? `${w.waiting} waiting` : "", w.done_today ? `${w.done_today} done today` : ""].filter(Boolean).join(", ");
  return `${w.doing ? `Now ${DOING[w.doing as WorkKind] ?? "a small job"}` : "Ready for small jobs"}${more ? ` (${more})` : ""}.`;
}

/** Whether Claude or ChatGPT can be asked, in plain words. Pure + tested. */
export function cloudLine(who: CloudWho, ctx: CloudCtx | null): string {
  if (!ctx) return "Checking…";
  const s = ctx.status?.[who];
  if (s?.low || (who === "claude" && ctx.low)) return "Allowance low: your own models carry on until it resets.";
  if (s?.ready || (who === "claude" && ctx.planner)) return "Ready.";
  return "Needs sign-in: use the one-click file on that PC's desktop.";
}

/** Who is in charge, what waits, what the Intel helps with, and the owner's Claude and ChatGPT plans. */
export function BrainPanel() {
  const d = useDriveLink();
  const brain = brainOf(d);
  const { jobs } = useJobQueue();
  const planner = plannerPeer(d.peers);
  const [cloud, setCloud] = useState<CloudCtx | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    let live = true;
    if (d.peers) void cloudCtx(d.peers, planner !== null).then((c) => live && setCloud(c));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d.peers]);
  if (!brain) return null;
  const intel = d.peers?.find((p) => p.id === "intel");
  const waiting = jobs.filter((j) => j.state === "waiting").length;
  const facts: [string, string][] = [
    ["In charge", `${MACHINE_LABEL[brain.leader]}. ${brain.why}`],
    ["Jobs waiting", waiting ? `${waiting}. ${brain.mode === "beast" ? "They're made one at a time" : waiting === 1 ? WAITS : "They start when the RTX 5080 is docked"}.` : "None."],
    ...(brain.leader === "pocket" && intel ? [["Intel PC helps with", workerLine(workerPeer(d)?.status.worker)] as [string, string]] : []),
  ];
  return (
    <div className="space-y-3 rounded-xl border border-border/70 bg-background/20 p-3 text-xs">
      <p className="font-semibold uppercase tracking-wider text-foreground/90">Who does what</p>
      <dl className="space-y-1.5">
        {facts.map(([k, v]) => (
          <div key={k} className="min-w-0 rounded-lg border border-border bg-card px-3 py-2">
            <dt className="font-semibold text-foreground">{k}</dt>
            <dd className="mt-0.5 break-words leading-relaxed text-muted-foreground">{v}</dd>
          </div>
        ))}
      </dl>
      <ul className="space-y-1.5" aria-label="Claude and ChatGPT">
        {(["claude", "chatgpt"] as const).map((who) => {
          const on = cloud?.on?.(who) ?? true;
          return (
            <li key={who}>
              <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-border bg-card px-3 py-2">
                <input
                  type="checkbox"
                  role="switch"
                  className="h-5 w-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  checked={on}
                  disabled={!cloud}
                  onChange={(e) => {
                    setCloudOn(who, e.target.checked);
                    redraw((n) => n + 1);
                  }}
                />
                <span className="min-w-0 leading-relaxed">
                  <span className="block font-semibold text-foreground">{CLOUD_NAME[who]}</span>
                  <span className="block break-words text-muted-foreground">{on ? cloudLine(who, cloud) : "Off. It's never asked."}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="leading-relaxed text-muted-foreground">
        They help with big plans and with a job your own models failed twice. Uses your existing plan. No extra cost.
      </p>
    </div>
  );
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

/** The newest kit published with this build of the site (scripts/kit-version.json). */
const SITE_KIT = (JSON.parse(kitVersionJson) as { version: string }).version;

const newer = (a: string, b: string) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
};

/** Each machine's kit: updates itself from kit 1.8.0; "Update now" skips the 30-minute wait. */
export function KitUpdates() {
  const d = useDriveLink();
  const [msg, setMsg] = useState<Record<string, string>>({});
  if (!d.peers?.length) return null;
  const update = async (i: number) => {
    const p = d.peers![i]!;
    setMsg((m) => ({ ...m, [p.id]: "Checking…" }));
    try {
      const r = (await (await peerFetch(p, "/og/update", { method: "POST" })).json()) as {
        updated?: boolean;
        latest?: string;
        error?: string;
      };
      setMsg((m) => ({
        ...m,
        [p.id]: r.updated
          ? `Updating to ${r.latest}: back in a few seconds`
          : r.error
            ? `Couldn't check: ${r.error}`
            : "Already the newest kit",
      }));
      if (r.updated) for (const ms of [6000, 15000]) setTimeout(() => void resolveDrive(), ms);
    } catch {
      setMsg((m) => ({ ...m, [p.id]: "That machine didn't answer" }));
    }
  };
  return (
    <ul className="space-y-1.5" aria-label="Kit updates">
      {d.peers.map((p, i) => {
        const auto = Boolean(p.status.kit?.auto_update);
        // The newest kit anyone knows of: what the machine found on GitHub, or what this site shipped with.
        const found = p.status.kit?.latest;
        const latest = found && newer(found, SITE_KIT) ? found : SITE_KIT;
        const behind = newer(latest, p.status.version);
        return (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-card px-3 py-2 text-xs">
            <span className="text-foreground">
              {MACHINE_LABEL[p.id]} · kit {p.status.version}
            </span>
            <span className="flex items-center gap-2 text-muted-foreground">
              {msg[p.id] ??
                (!auto
                  ? "Run the 1-click setup on it one last time: after that it updates itself"
                  : behind
                    ? `Kit ${latest} found: updating itself`
                    : "")}
              {auto && behind && (
                <Btn variant="ghost" onClick={() => void update(i)}>
                  Update now
                </Btn>
              )}
              {auto && !behind && !msg[p.id] && <span className="text-emerald-400">✓ Updated</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

const APP_LABEL = { engine: "OG SIGNAL ENGINE", copier: "Copy bot (OG SIGNAL BOT)" } as const;

/**
 * OG BOT's trading apps on your PCs (kit 1.8.7+): live status, turn on remotely, keep them on.
 * The drive kit restarts either one within 2 minutes when it stops, unless you stopped it here.
 */
/** One line about the signal engine: version, scanning, and which AI it is thinking with. */
export function engineLine(live: EngineLive, now = Date.now()): string {
  const bits: string[] = [];
  if (live.version) bits.push(`v${live.version}`);
  bits.push(live.paused ? "paused" : "scanning");
  const ai = live.ai;
  if (ai && ai.model) {
    const where = ai.source === "forge" ? "sharing the Forge's AI" : "its own AI";
    bits.push(`${where} (${ai.model}${typeof ai.ms === "number" ? `, ${(ai.ms / 1000).toFixed(1)}s` : ""})`);
  } else bits.push("no local AI yet");
  if (live.gpu?.ok) bits.push("GPU seat on");
  if (live.at) {
    const t = Date.parse(live.at);
    if (!Number.isNaN(t)) {
      const s = Math.max(0, Math.round((now - t) / 1000));
      bits.push(s < 90 ? "seen just now" : s < 3600 ? `seen ${Math.round(s / 60)} min ago` : `seen ${Math.round(s / 3600)} h ago`);
    }
  }
  return bits.join(" · ");
}

function EngineLine({ live }: { live: EngineLive }) {
  return <p className="w-full min-w-0 break-words border-t border-border/70 pt-2 text-xs leading-relaxed text-muted-foreground">{engineLine(live)}</p>;
}

/** What POST /og/forge answered (kit 1.9.25+; kept_for_signal_engine since 1.9.28). */
export type ForgeReply = {
  ok?: boolean;
  state?: string;
  error?: string;
  released?: boolean;
  still_running?: string[];
  kept_for_signal_engine?: string | null;
};

/** The message after pressing FORGE ON/OFF, from what the machine really did (not just that it answered). */
export function forgeReplyText(on: boolean, httpOk: boolean, r: ForgeReply | null): string {
  if (!httpOk || !r) return "That machine didn't answer";
  if (r.state === "ERROR" || r.error) return `Something went wrong: ${r.error ?? "unknown error"}`;
  if (on) return "On: the AI is starting (about a minute)";
  const left = r.still_running ?? [];
  if (left.length || r.released === false)
    return `Off, but still running: ${left.join(", ") || "unknown"}. Restart that PC before gaming`;
  if (r.kept_for_signal_engine)
    return `Off: ${r.kept_for_signal_engine} stays loaded for the OG SIGNAL ENGINE`;
  return "Off: memory freed, ready for gaming";
}

/** Plain-language readout from the drive's existing lifecycle status (kit 1.9.25+).
 * Older kits report only forge_off; never infer readiness or memory release.
 */
function forgeStatePresentation(status: Peer["status"]) {
  const state = (status as Peer["status"] & { forge_state?: unknown }).forge_state;
  switch (state) {
    case "OFF": return { label: "Game mode", detail: "Forge is off on this computer.", tone: "bg-muted-foreground" };
    case "STOPPING": return { label: "Stopping AI", detail: "Forge is stopping its engines and checking what is still running.", tone: "bg-warning" };
    case "STARTING": return { label: "Starting AI", detail: "Engines are starting and warming up.", tone: "bg-warning" };
    case "READY": return { label: "AI ready", detail: "The required AI engines are responding.", tone: "bg-success" };
    case "BUSY": return { label: "AI working", detail: "Forge is ready and currently working.", tone: "bg-success" };
    case "DEGRADED": return { label: "AI partly unavailable", detail: "An expected engine is not responding.", tone: "bg-warning" };
    case "ERROR": return { label: "Switch failed", detail: "The last Forge switch did not complete.", tone: "bg-destructive" };
    default: return { label: status.forge_off ? "Game mode" : "Forge on", detail: "Detailed AI status is not available from this kit.", tone: "bg-muted-foreground" };
  }
}

/**
 * Forge ON / OFF per machine (kit 1.9.8): Forge OFF frees the computer for gaming; the other machine does the
 * AI over the home Wi-Fi. The same switches are on the Pocket 4's desktop.
 */
export function ForgeSwitches() {
  const d = useDriveLink();
  const [msg, setMsg] = useState<Record<string, string>>({});
  const peers = (d.peers ?? []).filter((p) => typeof p.status.forge_off === "boolean");
  if (!peers.length) return null;
  const flip = async (p: Peer, on: boolean) => {
    setMsg((m) => ({ ...m, [p.id]: on ? "Turning the Forge on…" : "Turning the Forge off…" }));
    try {
      const r = await peerFetch(p, "/og/forge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on }),
      });
      const body = (await r.json().catch(() => null)) as ForgeReply | null;
      setMsg((m) => ({ ...m, [p.id]: forgeReplyText(on, r.ok, body) }));
      void resolveDrive();
    } catch {
      setMsg((m) => ({ ...m, [p.id]: "That machine didn't answer" }));
    }
  };
  return (
    <div className="space-y-2 rounded-xl border border-border/70 bg-background/20 p-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-foreground/90">Forge on / off</p>
      <ul className="space-y-1.5" aria-label="Forge switches">
        {peers.map((p) => {
          const off = Boolean(p.status.forge_off);
          const status = forgeStatePresentation(p.status);
          return (
            <li key={p.id} aria-label={MACHINE_LABEL[p.id]} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-lg border border-border bg-card p-3 text-xs">
              <div className="min-w-0 space-y-1">
                <p className="font-semibold text-foreground">{MACHINE_LABEL[p.id]}</p>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-foreground">
                  <span aria-hidden="true" className={cn("h-2.5 w-2.5 shrink-0 rounded-full", status.tone)} />
                  {status.label}
                </p>
                <p className="break-words leading-relaxed text-muted-foreground">{status.detail}</p>
              </div>
              <Btn variant="ghost" className="min-h-11 min-w-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" onClick={() => void flip(p, off)}>
                {off ? "Forge ON" : "Forge OFF"}
              </Btn>
              <p role="status" className="col-span-full min-w-0 break-words leading-relaxed text-muted-foreground empty:hidden">{msg[p.id]}</p>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What one of OG BOT's apps is doing, in a few words. Never promises a restart that Windows would refuse. */
export function appStateText(s: Pick<OgBotApp, "running" | "keep_on" | "needs_permission">): string {
  if (s.needs_permission) return s.running ? "running · the Forge needs permission to restart it" : "off · the Forge needs permission to start it";
  if (s.running) return s.keep_on ? "running · kept on" : "running";
  return s.keep_on ? "off · turning back on by itself" : "off";
}

export function OgBotAppsPanel() {
  const d = useDriveLink();
  const [apps, setApps] = useState<Record<string, OgBotApps>>({});
  const [msg, setMsg] = useState<Record<string, string>>({});
  const peers = (d.peers ?? []).filter((p) => p.status.apps?.supported || apps[p.id]?.supported);
  const send = async (p: Peer, app: "engine" | "copier", action: "start" | "stop" | "keep", on?: boolean) => {
    const k = `${p.id}:${app}`;
    setMsg((m) => ({ ...m, [k]: action === "start" ? "Turning on…" : action === "stop" ? "Stopping…" : "Saving…" }));
    try {
      const r = (await (
        await peerFetch(p, "/og/apps", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ app, action, ...(on === undefined ? {} : { on }) }),
        })
      ).json()) as { ok?: boolean; error?: string; apps?: OgBotApps };
      if (r.apps) setApps((a) => ({ ...a, [p.id]: r.apps! }));
      setMsg((m) => ({ ...m, [k]: r.ok ? (action === "start" ? "On its way: it shows as running within a minute" : "Done") : `Couldn't: ${r.error ?? "no answer"}` }));
    } catch {
      setMsg((m) => ({ ...m, [k]: "That machine didn't answer" }));
    }
  };
  useEffect(() => {
    if (!peers.length) return;
    let stop = false;
    const tick = async () => {
      for (const p of peers) {
        try {
          const r = await peerFetch(p, "/og/apps");
          if (r.ok && !stop) {
            const a = (await r.json()) as OgBotApps;
            setApps((x) => ({ ...x, [p.id]: a }));
          }
        } catch {
          /* off */
        }
      }
    };
    void tick();
    const t = window.setInterval(() => void tick(), 20_000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peers.map((p) => p.id + p.base).join("|")]);

  const rows = peers.flatMap((p) => {
    const a = apps[p.id] ?? p.status.apps;
    if (!a?.supported) return [];
    return (["engine", "copier"] as const)
      .filter((app) => a[app].installed)
      .map((app) => ({ p, app, s: a[app] }));
  });
  if (!rows.length) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-semibold uppercase tracking-wider text-foreground/90">OG BOT on your PCs</p>
      <ul className="space-y-1.5" aria-label="OG BOT apps">
        {rows.map(({ p, app, s }) => {
          const k = `${p.id}:${app}`;
          return (
            <li key={k} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-card px-3 py-2 text-xs">
              <span className="flex items-center gap-2 text-foreground">
                <span className={cn("h-2 w-2 rounded-full", s.running ? "bg-emerald-400" : "bg-red-500")} />
                {APP_LABEL[app]} · {MACHINE_LABEL[p.id]}
              </span>
              <span className="flex flex-wrap items-center gap-2 text-muted-foreground">
                {msg[k] ?? appStateText(s)}
                {!s.running && (
                  <Btn variant="ghost" onClick={() => void send(p, app, "start")}>
                    Turn on
                  </Btn>
                )}
                {app === "copier" && s.running && (
                  <Btn variant="ghost" onClick={() => void send(p, app, "stop")}>
                    Stop
                  </Btn>
                )}
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={s.keep_on}
                    onChange={(e) => void send(p, app, "keep", e.target.checked)}
                  />
                  Keep on
                </label>
              </span>
              {app === "engine" && s.live && <EngineLine live={s.live} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Where a key may be sent: the machine's encrypted link, never the home Wi-Fi relay (its door refuses keys). */
export function keyRoute(p: Peer): Pick<Peer, "base" | "remote"> | null {
  if (!p.lan) return p;
  return p.status.public_url ? { base: p.status.public_url, remote: true } : null;
}

/**
 * The self-repair key (kit 1.9.39; the owner, 2026-12-24: "Build the paste-in key box"). Pasted once, sent to each
 * PC over its encrypted link, checked with GitHub there and saved in that PC's og-drive.json. Never stored here.
 */
export function SelfRepairKey() {
  const d = useDriveLink();
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const peers = (d.peers ?? []).filter((p) => p.status.self_repair !== undefined);
  if (!peers.length) return null;
  const send = async (value: string) => {
    setBusy(true);
    await Promise.all(
      peers.map(async (p) => {
        const route = keyRoute(p);
        if (!route) {
          setMsg((m) => ({ ...m, [p.id]: "Not reachable over the internet right now. Try again in a few minutes." }));
          return;
        }
        setMsg((m) => ({ ...m, [p.id]: "Checking with GitHub…" }));
        try {
          const r = await peerFetch(route, "/og/repair/key", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: value }),
          });
          const b = (await r.json().catch(() => null)) as { saved?: boolean; checked?: boolean; error?: string } | null;
          const text = !r.ok
            ? r.status === 404
              ? "Needs kit 1.9.39: it updates itself within 30 minutes"
              : (b?.error ?? `Refused (${r.status})`)
            : !b?.saved
              ? "Key removed"
              : b.checked
                ? "✓ Saved. OG BOT can now take its tasks"
                : "Saved (GitHub couldn't be asked just now; it's checked when used)";
          setMsg((m) => ({ ...m, [p.id]: text }));
        } catch {
          setMsg((m) => ({ ...m, [p.id]: "That machine didn't answer" }));
        }
      }),
    );
    setToken("");
    setBusy(false);
    void resolveDrive();
  };
  return (
    <div className="space-y-2 rounded-xl border border-border/70 bg-background/20 p-3 text-xs">
      <p className="font-semibold uppercase tracking-wider text-foreground/90">OG BOT self-repair key</p>
      <p className="leading-relaxed text-muted-foreground">
        A GitHub fine-grained token for OG-BOT-AI-FORGE only (Contents and Issues: read and write). It lets OG BOT take
        its tasks and push its fixes. It's saved only on your PCs, never on this website.
      </p>
      <ul className="space-y-1" aria-label="Self-repair key on each PC">
        {peers.map((p) => (
          <li key={p.id} className="flex flex-wrap justify-between gap-2 rounded border border-border bg-card px-3 py-2">
            <span className="text-foreground">{MACHINE_LABEL[p.id]}</span>
            <span role="status" className="text-muted-foreground">
              {msg[p.id] ?? (p.status.self_repair?.token ? <span className="text-emerald-400">✓ Has a key</span> : "No key yet")}
            </span>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (token.trim()) void send(token.trim());
        }}
      >
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label="GitHub token"
          placeholder="github_pat_…"
          className="min-h-11 min-w-0 flex-1 rounded border border-input bg-background px-2 font-mono text-xs"
          value={token}
          onChange={(e) => setToken(e.target.value)}
        />
        <Btn disabled={busy || !token.trim()} className="min-h-11">
          {busy ? "Saving…" : "Save on my PCs"}
        </Btn>
      </form>
    </div>
  );
}
