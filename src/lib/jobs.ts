import { useSyncExternalStore } from "react";
import { driveLink, peerFetch, type MachineId, type Peer } from "./drive-link";
import { PRINTERS, type PrinterId } from "./print3d";

/**
 * Job history, the same on every signed-in device. Each computer's drive server keeps its own book (og_jobs.py)
 * and follows renders to their end by itself; the studio reads every computer that answers and merges them.
 * The last list is kept in this browser, so it still shows when a computer is off.
 */

export type JobKind = "image" | "song" | "video" | "print" | "build" | "other";
/** "unknown": a state from a newer or broken kit; shown as such, never treated as running or finished (Forge #52). */
export type JobState = "running" | "done" | "failed" | "stopped" | "interrupted" | "unknown";
export type Job = {
  id: string;
  kind: JobKind;
  title: string;
  machine: MachineId;
  state: JobState;
  step: string;
  error: string;
  created: number;
  updated: number;
  files: { filename: string; subfolder: string; type: string }[];
  meta: { height_mm?: number; printer?: PrinterId; reply?: string; project?: string; thumb?: string; chat?: string };
  /** Print desk jobs: the checked model, and its coloured version. */
  print: string;
  styled: string;
  total: number;
  finished: number;
};
type View = { machine: MachineId; items: Job[]; removed: string[] };

const KINDS: JobKind[] = ["image", "song", "video", "print", "build", "other"];
const STATES: JobState[] = ["running", "done", "failed", "stopped", "interrupted", "unknown"];
const str = (v: unknown, max = 300) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/**
 * One job row as a computer sent it, checked (Forge #52). Older and newer kits can send fields this page doesn't know:
 * an unknown state shows as "unknown" (never invented as running or done), an unknown kind as "other", and a row
 * without an id or machine is skipped so the rest of the list still shows. Pure + tested.
 */
export function cleanJob(raw: unknown): Job | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Record<keyof Job, unknown>>;
  const id = str(r.id, 64);
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return null;
  if (r.machine !== "intel" && r.machine !== "pocket") return null;
  const files = Array.isArray(r.files)
    ? r.files.filter((f): f is Job["files"][number] => !!f && typeof f === "object" && typeof (f as { filename?: unknown }).filename === "string")
        .map((f) => ({ filename: str(f.filename, 300), subfolder: str(f.subfolder, 300), type: str(f.type, 20) }))
    : [];
  return {
    id,
    kind: KINDS.includes(r.kind as JobKind) ? (r.kind as JobKind) : "other",
    title: str(r.title) || "Job",
    machine: r.machine,
    state: STATES.includes(r.state as JobState) ? (r.state as JobState) : "unknown",
    step: str(r.step, 200),
    error: str(r.error),
    created: num(r.created),
    updated: num(r.updated),
    files,
    meta: cleanMeta(r.meta),
    print: str(r.print, 64),
    styled: str(r.styled, 64),
    total: Math.max(1, num(r.total) || 1),
    finished: num(r.finished),
  };
}

/** Each meta field to its own type and size; anything else is left out, so a screen can show it as is (Forge #55). Pure + tested. */
export function cleanMeta(raw: unknown): Job["meta"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const m = raw as Partial<Record<keyof Job["meta"], unknown>>;
  const out: Job["meta"] = {};
  if (typeof m.height_mm === "number" && Number.isFinite(m.height_mm) && m.height_mm > 0) out.height_mm = m.height_mm;
  if (typeof m.printer === "string" && PRINTERS.some((p) => p.id === m.printer)) out.printer = m.printer as PrinterId;
  for (const k of ["reply", "project", "chat"] as const) {
    const v = m[k];
    if (typeof v === "string" && v) out[k] = v.slice(0, 2000);
  }
  if (typeof m.thumb === "string" && m.thumb.startsWith("data:image/jpeg;base64,") && m.thumb.length <= 6000) out.thumb = m.thumb;
  return out;
}

/** Every good row of a list (from a computer or this browser's copy); bad rows are dropped, never the list. Pure + tested. */
export function cleanJobs(raw: unknown): Job[] {
  return Array.isArray(raw) ? raw.map(cleanJob).filter((j): j is Job => j !== null) : [];
}

/**
 * One list from every computer's book. A computer knows its own jobs best; copies fill in for one that's off.
 * `old` is the list this browser had: kept only for computers that didn't answer. Pure + tested.
 */
export function mergeJobs(views: View[], old: Job[]): Job[] {
  const answered = new Set(views.map((v) => v.machine));
  const gone = new Set(views.flatMap((v) => v.removed));
  const best = new Map<string, Job>();
  const put = (j: Job, own: boolean) => {
    const b = best.get(j.id);
    if (!gone.has(j.id) && (!b || own || (!answered.has(j.machine) && j.updated > b.updated))) best.set(j.id, j);
  };
  for (const j of old) if (!answered.has(j.machine)) put(j, false);
  for (const v of views) for (const j of v.items) if (j.machine !== v.machine) put(j, false);
  for (const v of views) for (const j of v.items) if (j.machine === v.machine) put(j, true);
  return [...best.values()].sort((a, b) => b.created - a.created);
}

export function newJobId(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `job-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const KEY = "og-jobs-v1";
const NONE: Job[] = [];
let jobs: Job[] = NONE;
let on: Set<MachineId> = new Set();
let loaded = false;
let timer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const peers = (): Peer[] => driveLink.get().peers ?? [];
/** The computer a job belongs to, when it can be reached now. */
export const peerOf = (j: Pick<Job, "machine">) => peers().find((p) => p.id === j.machine) ?? null;

async function call<T>(p: Peer, body?: unknown): Promise<T | null> {
  try {
    const r = await peerFetch(p, "/og/jobs", {
      signal: AbortSignal.timeout(8000),
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null; // off, asleep, or an older kit
  }
}

let asked = 0;
let shownAsk = 0;
export async function refreshJobs(): Promise<void> {
  const mine = ++asked;
  const views = (await Promise.all(peers().map((p) => call<View>(p))))
    .filter((v): v is View => Array.isArray(v?.items) && Array.isArray(v?.removed))
    .map((v) => ({ ...v, items: cleanJobs(v.items), removed: v.removed.filter((x): x is string => typeof x === "string") }));
  if (mine < shownAsk) return; // a newer answer came first
  shownAsk = mine;
  on = new Set(views.map((v) => v.machine));
  const next = mergeJobs(views, jobs);
  if (JSON.stringify(next) === JSON.stringify(jobs)) return;
  jobs = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(jobs.slice(0, 80)));
  } catch {
    // full or switched off: the list is still on the computers
  }
  listeners.forEach((l) => l());
}

function loop() {
  timer = null;
  const again = () => {
    if (listeners.size && !timer) timer = setTimeout(loop, jobs.some((j) => j.state === "running") ? 4000 : 15_000);
  };
  if (typeof document !== "undefined" && document.hidden) again();
  else void refreshJobs().finally(again);
}

function subscribe(l: () => void) {
  if (!loaded) {
    loaded = true;
    try {
      const old = cleanJobs(JSON.parse(localStorage.getItem(KEY) ?? "[]"));
      if (Array.isArray(old) && old.length) (jobs = old), queueMicrotask(() => listeners.forEach((x) => x()));
    } catch {
      // nothing kept here yet
    }
  }
  listeners.add(l);
  if (!timer) timer = setTimeout(loop, 0);
  const off = driveLink.subscribe(() => {
    // a computer came or went: look again soon
    if (peers().some((p) => !on.has(p.id)) && timer) (clearTimeout(timer), (timer = setTimeout(loop, 500)));
  });
  return () => {
    off();
    listeners.delete(l);
    if (!listeners.size && timer) (clearTimeout(timer), (timer = null));
  };
}

export const useJobs = () => useSyncExternalStore(subscribe, () => jobs, () => NONE);

const stoppers = new Map<string, () => void>();

export async function stopJob(j: Job): Promise<boolean> {
  const p = peerOf(j);
  const r = p ? await call(p, { stop: j.id }) : null; // first there, so nothing new starts
  stoppers.get(j.id)?.();
  await refreshJobs();
  return r !== null;
}

/** Take jobs off the list on every computer that answers. The pictures and models stay where they are. */
export async function removeJobs(ids: string[]): Promise<boolean> {
  const done = await Promise.all(peers().map((p) => call(p, { remove: ids })));
  await refreshJobs();
  return done.some((x) => x !== null);
}

export type Lead = { state?: JobState; error?: string; print?: string; meta?: Job["meta"]; project?: { name: string; files: Record<string, string> } };
export type LeadJob = { id: string; kind: JobKind; title: string; ready: Promise<void>; step: (t: string) => void; close: (state: JobState, more?: Lead) => void };

/**
 * A job this screen leads through several steps (3D prints, builds). It checks in every 30 seconds; if the studio is
 * closed the computer notices, finishes what it can and says so. `onStop` runs when it's stopped from another device.
 */
export function leadJob(base: string, job: { kind: JobKind; title: string; meta?: Job["meta"] }, onStop: () => void): LeadJob {
  const id = newJobId();
  const title = job.title.slice(0, 300);
  let step = "";
  let shown = "";
  let over = false;
  // Every message is numbered so the computer can ignore one that arrives late: a 30 s check-in sent before "done"
  // must never open a finished job again (Forge #46).
  let seq = 0;
  const send = async (more: Lead = {}, tries = 1): Promise<void> => {
    const { project, ...rest } = more;
    const n = ++seq;
    // Too big to keep a copy of: the entry is still worth having.
    const files = project && JSON.stringify(project).length < 1_500_000 ? { project } : {};
    try {
      const r = await fetch(`${base}/og/jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ job: { ...job, title, id, step, seq: n, ...rest, ...(rest.meta ? { meta: { ...job.meta, ...rest.meta } } : {}) }, ...files }),
        signal: AbortSignal.timeout(6000),
      });
      if (r.ok && ((await r.json()) as { state?: string }).state === "stopped" && !over) onStop();
    } catch {
      if (tries > 1) return new Promise<void>((ok) => setTimeout(() => ok(send(more, tries - 1)), 3000));
    }
  };
  const beat = setInterval(() => void send(), 30_000);
  stoppers.set(id, onStop);
  return {
    id,
    kind: job.kind,
    title,
    ready: send(),
    step(t) {
      step = t;
      const what = t.split(" · ").filter((x) => !/^\d+ s$/.test(x)).join(" · "); // the seconds tick by themselves
      if (what !== shown && !over) (shown = what), void send();
    },
    close(state, more = {}) {
      over = true;
      clearInterval(beat);
      stoppers.delete(id);
      void send({ ...more, state }, 3).then(() => (listeners.size ? refreshJobs() : undefined));
    },
  };
}

export async function jobProject(j: Job): Promise<{ name: string; files: Record<string, string> }> {
  const p = peerOf(j);
  const r = p ? await peerFetch(p, `/og/jobs/${j.id}/project`) : null;
  if (!r?.ok) throw new Error("That version isn't on the computer any more.");
  return (await r.json()) as { name: string; files: Record<string, string> };
}

export async function jobPrintFile(j: Job, name: "model.3mf" | "model.stl"): Promise<Blob> {
  const p = peerOf(j);
  const r = p ? await peerFetch(p, `/og/print/${j.styled || j.print}/${name}`) : null;
  if (!r?.ok) throw new Error("The file didn't load. Try again.");
  return r.blob();
}
