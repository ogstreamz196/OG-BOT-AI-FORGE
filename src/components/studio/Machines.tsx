import { cn } from "@/lib/utils";
import { useState } from "react";
import { Btn } from "./ui";
import {
  ago,
  MACHINE_LABEL,
  pairThisComputer,
  peerFetch,
  resolveDrive,
  shareTarget,
  useDriveLink,
  useGpuBusy,
  visibilityProblem,
  type Machine,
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
    },
    {
      key: "pocket",
      label: "Pocket 4",
      on: pocket!.online,
      here: pocket!.here,
      lastSeen: pocket!.lastSeen,
    },
    {
      key: "gpu",
      label: "RTX 5080",
      on: pocket!.online ? pocket!.gpu : pocket!.online === null ? null : false,
      here: false,
      lastSeen: null,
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
  return (
    <ul className="space-y-1.5" aria-label="Your machines">
      {d.mode === "direct" && (
        <li className="rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground/90">
          This computer has Ollama running but not the OG-BOT kit, so it can&apos;t tell which
          machine it is. Run the 1-click setup on it (D docked, T on its own).
        </li>
      )}
      {machineRows(d.machines).map((r) => (
        <li
          key={r.key}
          className="flex items-center justify-between gap-2 rounded border border-border bg-card px-3 py-2 text-xs"
        >
          <span className="flex items-center gap-2 text-foreground">
            <span className={cn("h-2 w-2 rounded-full", dot(r.on))} aria-hidden />
            {r.label}
            {r.here && (
              <span className="rounded bg-primary/20 px-1.5 text-[10px] text-primary">
                this one
              </span>
            )}
          </span>
          <span className="text-muted-foreground">
            {r.on === null
              ? "checking…"
              : r.on
                ? r.key === "gpu"
                  ? "docked · BEAST MODE (High performance, 32k context, images & video on)"
                  : r.key === "intel" && sharing
                    ? busy
                      ? "on · running chat & code while the 5080 renders"
                      : "on · takes chat & code while the 5080 renders"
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
    </ul>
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
        const latest = p.status.kit?.latest;
        const behind = Boolean(latest && newer(latest, p.status.version));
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
                    : "Updates itself")}
              {auto && (
                <Btn variant="ghost" onClick={() => void update(i)}>
                  Update now
                </Btn>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
