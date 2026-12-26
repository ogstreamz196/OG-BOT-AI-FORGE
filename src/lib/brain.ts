import { useSyncExternalStore } from "react";
import type { BrainView, CloudStatus, CloudWho, CloudWhy, WorkBody, WorkItem } from "./brain-types";
import { cloudOn, cloudStatus } from "./cloud-ai";
import { peerFetch, type DriveLink, type MachineId, type Peer } from "./drive-link";
import { SYSTEM_PROMPT } from "./local-ai";

/**
 * The AI's tunable "logic": the system prompt that drives the builder, plus
 * whether model chaining (reason→build) is allowed. Editing this is how the AI
 * (or the user) improves its own behaviour at runtime. Guarded by the
 * "self-tune" permission in the UI. Persisted to localStorage; always reversible.
 */

export type Brain = {
  systemPrompt: string;
  chain: boolean;
  /** Router/dispatcher model; empty = auto-pick the best small model installed. */
  routerModel: string;
  /** When true, the router names the exact build model; otherwise it picks a category. */
  routeByName: boolean;
  /**
   * Smart routing: use a live LLM dispatcher to pick a specialist model per task.
   * Off by default for speed — the fast path builds with one warm model and no
   * extra round-trips.
   */
  smartRoute: boolean;
};

export const DEFAULT_BRAIN: Brain = {
  systemPrompt: SYSTEM_PROMPT,
  chain: false,
  routerModel: "",
  routeByName: false,
  smartRoute: false,
};

const STORAGE_KEY = "og-brain-v1";

function load(): Brain {
  if (typeof localStorage === "undefined") return { ...DEFAULT_BRAIN };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw
      ? { ...DEFAULT_BRAIN, ...(JSON.parse(raw) as Partial<Brain>) }
      : { ...DEFAULT_BRAIN };
  } catch {
    return { ...DEFAULT_BRAIN };
  }
}

const SERVER_SNAPSHOT: Brain = { ...DEFAULT_BRAIN };
let state: Brain = { ...DEFAULT_BRAIN };
const listeners = new Set<() => void>();
let hydrated = false;

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore */
  }
}

export const brain = {
  get: () => state,
  subscribe(l: () => void) {
    if (!hydrated && typeof window !== "undefined") {
      hydrated = true;
      const next = load();
      if (JSON.stringify(next) !== JSON.stringify(state)) {
        state = next;
        listeners.forEach((x) => x());
      }
    }
    listeners.add(l);
    return () => listeners.delete(l);
  },
  set(patch: Partial<Brain>) {
    state = { ...state, ...patch };
    persist();
    listeners.forEach((l) => l());
  },
  reset() {
    state = { ...DEFAULT_BRAIN };
    persist();
    listeners.forEach((l) => l());
  },
};

export function useBrain() {
  return useSyncExternalStore(brain.subscribe, brain.get, () => SERVER_SNAPSHOT);
}

// ── one brain across both PCs (docs/INTERFACE_CONTRACT.md) ───────────────────────
const isDocked = (p: Peer) => p.status.tier === "ultra" || Boolean(p.status.hardware?.rtx5080);

/** Who is in charge, as the PCs say it; worked out from what they report when their kit is older. Null when neither answers. Pure + tested. */
export function brainOf(link: Pick<DriveLink, "peers">): BrainView | null {
  const peers = link.peers ?? [];
  const said = peers.flatMap((p) => (p.status.brain ? [p.status.brain] : []));
  // A PC that says "I lead" knows best; right after docking or undocking both may say so, and then the one with the card counts.
  const lead = said.filter((b) => b.leads);
  const view = lead.find((b) => b.mode === "beast") ?? lead[0] ?? said[0];
  if (view) return view;
  const on = peers.filter((p) => !p.status.forge_off);
  const card = on.find(isDocked);
  const boss = card ?? on.find((p) => p.id === "intel") ?? on[0];
  if (!boss) return null;
  return {
    leader: boss.id,
    me: boss.id,
    leads: true,
    mode: card ? "beast" : boss.id === "intel" ? "intel" : "solo",
    since: 0,
    why: card ? "The RTX 5080 is docked." : boss.id === "intel" ? "The RTX 5080 isn't docked." : "The Intel PC isn't answering.",
    workers: on.filter((p) => p !== boss).map((p) => p.id),
  };
}

/** The Intel, when it's helping the docked Pocket with small jobs. Pure + tested. */
export function workerPeer(link: Pick<DriveLink, "peers">): Peer | null {
  if (brainOf(link)?.leader !== "pocket") return null;
  return link.peers?.find((p) => p.id === "intel" && p.status.worker && !p.status.forge_off) ?? null;
}

/** Where jobs for the RTX 5080 wait: the PC in charge, or the Intel when the kits are older. Pure + tested. */
export function queueHome(link: Pick<DriveLink, "peers">): Peer | null {
  const at = (id: MachineId | undefined) => link.peers?.find((p) => p.id === id && !p.status.forge_off);
  const boss = at(brainOf(link)?.leader);
  return (boss?.status.brain ? boss : at("intel")) ?? null;
}

export const CLOUD_NAME: Record<CloudWho, string> = { claude: "Claude", chatgpt: "ChatGPT" };
export type CloudCtx = {
  /** A PC whose Claude can plan (/og/plan), with enough of the plan's allowance left. */
  planner?: boolean;
  /** Little of the Claude plan's allowance is left, as its planner says. */
  low?: boolean;
  status?: CloudStatus | null;
  on?: (who: CloudWho) => boolean;
};
export type CloudRoute = { who: CloudWho; /** The planner built for it, or a plain question. */ via: "plan" | "ask" };

/** Which of the owner's cloud plans may be asked, best first. None left means the local models do it. Pure + tested. */
export function cloudRoutes(why: CloudWhy, ctx: CloudCtx): CloudRoute[] {
  return (["claude", "chatgpt"] as const).flatMap((who): CloudRoute[] => {
    const s = ctx.status?.[who];
    if ((ctx.on && !ctx.on(who)) || s?.low || (who === "claude" && ctx.low)) return [];
    if (who === "claude" && why === "plan" && ctx.planner) return [{ who, via: "plan" }];
    return s?.ready ? [{ who, via: "ask" }] : [];
  });
}

/** What the cloud plans can do this minute. Never throws. */
export async function cloudCtx(peers: Peer[] | undefined, planner: boolean): Promise<CloudCtx> {
  const status = await Promise.resolve().then(() => cloudStatus(peers)).catch(() => null);
  return { planner, low: (peers ?? []).some((p) => p.status.claude_usage?.warn), status, on: cloudOn };
}

export type Task = "chat" | "build" | "helper" | "media" | CloudWhy;
export type WhoCtx = CloudCtx & {
  /** The RTX 5080 is docked and may be used. */
  docked?: boolean;
  /** The leader's card is rendering. */
  busy?: boolean;
  /** The Intel takes small jobs. */
  worker?: boolean;
  /** A whole site or another big plan, not a small edit. */
  big?: boolean;
  /** Whose second opinion the owner asked for. */
  ask?: CloudWho;
};
export type Who = { where: "leader" | "worker" | "wait" | CloudWho; why: string };
export const WAITS = "It starts when the RTX 5080 is docked";

/** Which place does a job: the owner's own models first, and Claude or ChatGPT only for the three things they're for. Pure + tested. */
export function whoDoes(task: Task, ctx: WhoCtx): Who {
  const leader = (why: string): Who => ({ where: "leader", why });
  if (task === "media") return ctx.docked ? leader("The RTX 5080 makes it.") : { where: "wait", why: `${WAITS}.` };
  if (task === "helper") return ctx.busy && ctx.worker ? { where: "worker", why: "The Intel PC does small jobs while the RTX 5080 is busy." } : leader("The PC in charge does it.");
  if (task === "chat" || task === "build") return leader("Your own models do it.");
  if (task === "plan" && !ctx.big) return leader("It's a small change, so your own models plan it.");
  const routes = cloudRoutes(task, ctx);
  const pick = task === "second_opinion" && ctx.ask ? routes.find((r) => r.who === ctx.ask) : routes[0];
  if (!pick) return leader("Claude and ChatGPT are off, not signed in or low on allowance, so your own models do it.");
  const name = CLOUD_NAME[pick.who];
  return { where: pick.who, why: task === "plan" ? `${name} plans it, your own models do the work.` : task === "second_opinion" ? `You asked for ${name}'s opinion.` : `Your own model couldn't do it, so ${name} has one try.` };
}

const WORK_FOR_MS = 90_000;
const stopped = () => new DOMException("Stopped", "AbortError");

/** Give a small job to the Intel and wait for its answer. When it can't (older kit, busy, failed, too slow), `onLeader` does it instead. */
export async function askWorker(
  peer: Pick<Peer, "base" | "remote">,
  body: WorkBody,
  o: { onLeader: () => Promise<string>; signal?: AbortSignal; send?: typeof peerFetch; every?: number; within?: number },
): Promise<string> {
  const send = o.send ?? peerFetch;
  const end = Date.now() + (o.within ?? WORK_FOR_MS);
  const read = async (path: string, init: RequestInit = {}) => {
    const r = await send(peer, path, { ...init, signal: AbortSignal.any([AbortSignal.timeout(10_000), ...(o.signal ? [o.signal] : [])]) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return (await r.json()) as WorkItem;
  };
  let id = "";
  let text = "";
  try {
    let job = await read("/og/work", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    id = job.id;
    while ((job.state === "waiting" || job.state === "working") && Date.now() < end && !o.signal?.aborted) {
      await new Promise((r) => setTimeout(r, o.every ?? 1200));
      if (o.signal?.aborted) break;
      job = await read(`/og/work/${encodeURIComponent(id)}`);
    }
    if (job.state !== "waiting" && job.state !== "working") id = ""; // finished: nothing to cancel
    if (job.state === "done") text = job.text?.trim() ?? "";
  } catch {
    // the leader does it
  }
  if (id) void send(peer, `/og/work/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  if (o.signal?.aborted) throw stopped();
  return text || o.onLeader();
}

/** A small job (a title, a picture prompt, sorting): to the Intel while the card is busy, else to the PC in charge. */
export function smallJob(link: Pick<DriveLink, "peers">, busy: boolean, body: WorkBody, onLeader: () => Promise<string>, signal?: AbortSignal): Promise<string> {
  const peer = workerPeer(link);
  if (!peer || whoDoes("helper", { busy, worker: true }).where !== "worker") return onLeader();
  return askWorker(peer, body, { onLeader, ...(signal ? { signal } : {}) });
}

const PRIVATE = new RegExp(
  [
    String.raw`data:[\w.+-]+/[\w.+-]+[^\s"'()<>\\]*`, // pictures inside the code
    String.raw`(?:https?://)?(?:localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?::\d+)?`,
    String.raw`https?://[a-z0-9-]+\.trycloudflare\.com`,
    String.raw`\b(?:sk|pk|rk|sb_secret|sb_publishable|ghp|gho|github_pat|xox[abp])[-_][\w-]{16,}`,
    String.raw`\beyJ[\w-]{10,}\.[\w-]+\.[\w-]+`, // sign-in tokens
  ].join("|"),
  "gi",
);
/**
 * What may leave the home: `hide` swaps picture data, addresses of the PCs and keys for a marker, and `show` puts them back
 * in the answer, so code that comes back still works. Pure + tested.
 */
export function cloudSafe() {
  const kept: string[] = [];
  return {
    hide: (text: string) =>
      text.replace(PRIVATE, (x) => {
        const at = kept.indexOf(x);
        return `[[kept-${at < 0 ? kept.push(x) : at + 1}]]`;
      }),
    show: (text: string) => text.replace(/\[\[kept-(\d+)\]\]/g, (as, n: string) => kept[Number(n) - 1] ?? as),
  };
}
