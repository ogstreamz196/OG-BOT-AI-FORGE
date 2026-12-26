/**
 * Claude and ChatGPT, on the plans the owner already has (docs/INTERFACE_CONTRACT.md, part D; the owner, 2026-12-26: "dont want any
 * additional cost"). The studio asks whichever PC is signed in (og_cloud.py runs the official programs there); there are no keys here
 * and nothing can be bought. When a plan is low, used up or signed out, this says so and the local models carry on.
 */
import type { CloudAnswer, CloudAsk, CloudStatus, CloudWho } from "./brain-types";
import { driveLink, peerFetch, type Peer } from "./drive-link";

export const CLOUD_LABEL: Record<CloudWho, string> = { claude: "Claude", chatgpt: "ChatGPT" };
/** The PC refuses more than this (question, instructions and answer shape together). */
export const CLOUD_MAX_CHARS = 60_000;
/** Longer than the PC needs at most (90 s to read the allowance, 180 s to answer), so its own explanation arrives first. */
const TIMEOUT_MS = 270_000;
const WHO: CloudWho[] = ["claude", "chatgpt"];
const key = (who: CloudWho) => `og-cloud-${who}`;

type One = CloudStatus[CloudWho];

/** Why a question wasn't answered. `low`: the plan has little or nothing left. */
export class CloudError extends Error {
  constructor(
    message: string,
    readonly low = false,
  ) {
    super(message);
    this.name = "CloudError";
  }
}

/** What one PC says about one of them; null from an older kit, or while its Forge is off. */
function said(peer: Peer, who: CloudWho): One | null {
  const all = (peer.status as { cloud?: Partial<Record<CloudWho, Partial<One> | null>> | null }).cloud;
  const s = all?.[who];
  if (!s || peer.status.forge_off) return null;
  return { ready: s.ready === true, low: s.low === true, note: typeof s.note === "string" ? s.note : "" };
}

const rank = (s: One) => (s.ready ? (s.low ? 1 : 2) : 0);

/** The PC that can best ask it: signed in, and with enough of the plan left. Null when none is signed in. Pure + tested. */
export function cloudPeer(peers: Peer[] | undefined, who: CloudWho): Peer | null {
  let best: { peer: Peer; rank: number } | null = null;
  for (const peer of peers ?? []) {
    const s = said(peer, who);
    if (s?.ready && rank(s) > (best?.rank ?? 0)) best = { peer, rank: rank(s) };
  }
  return best?.peer ?? null;
}

/** Both of them across all PCs: ready when any PC is signed in. Pure + tested. */
export function cloudStatus(peers: Peer[] | undefined): CloudStatus {
  const one = (who: CloudWho): One => {
    const all = (peers ?? []).map((p) => said(p, who)).filter((s): s is One => s !== null);
    all.sort((a, b) => rank(b) - rank(a));
    return all[0] ?? { ready: false, low: false, note: `${CLOUD_LABEL[who]} isn't set up on a computer that's on.` };
  };
  return { claude: one("claude"), chatgpt: one("chatgpt") };
}

/** The owner's switch for each (on unless switched off). */
export function cloudOn(who: CloudWho): boolean {
  try {
    return localStorage.getItem(key(who)) !== "off";
  } catch {
    return true;
  }
}
export function setCloudOn(who: CloudWho, on: boolean) {
  try {
    localStorage.setItem(key(who), on ? "on" : "off");
  } catch {
    // storage is off: it's on again next time
  }
}

/** Which of them may be asked right now: switched on, signed in, enough left. Pure apart from the switches. */
export function cloudReady(peers: Peer[] | undefined): CloudWho[] {
  const s = cloudStatus(peers);
  return WHO.filter((who) => cloudOn(who) && s[who].ready && !s[who].low);
}

/** For tests: the PCs, and how one of them is called. */
export type CloudVia = { peers?: Peer[]; call?: typeof peerFetch };

/** One question to Claude or ChatGPT through the signed-in PC. Throws a CloudError with a line the owner can read. */
export async function askCloud(who: CloudWho, opts: CloudAsk, via: CloudVia = {}): Promise<CloudAnswer> {
  const name = CLOUD_LABEL[who];
  if (!cloudOn(who)) throw new CloudError(`${name} is switched off.`);
  if (!opts.prompt.trim()) throw new CloudError("There's nothing to ask.");
  if (opts.prompt.length + (opts.system?.length ?? 0) > CLOUD_MAX_CHARS) throw new CloudError(`That's too long for ${name}.`);
  const peers = via.peers ?? driveLink.get().peers;
  const peer = cloudPeer(peers, who);
  const state = cloudStatus(peers)[who];
  if (!peer) throw new CloudError(state.note || `${name} isn't signed in on either computer.`);
  if (state.low) throw new CloudError(state.note || `Little of the ${name} plan is left, so your own models carry on.`, true);
  const limit = AbortSignal.timeout(TIMEOUT_MS);
  let r: Response;
  try {
    r = await (via.call ?? peerFetch)(peer, "/og/cloud", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        who,
        prompt: opts.prompt,
        why: opts.why,
        ...(opts.system ? { system: opts.system } : {}),
        ...(opts.schema !== undefined ? { schema: opts.schema } : {}),
      }),
      signal: opts.signal ? AbortSignal.any([opts.signal, limit]) : limit,
    });
  } catch (e) {
    if (opts.signal?.aborted) throw e; // the owner stopped it
    throw new CloudError(limit.aborted ? `${name} took too long. Your own models carry on.` : `The computer that asks ${name} didn't answer.`);
  }
  const d = (await r.json().catch(() => ({}))) as { text?: unknown; ms?: unknown; error?: unknown; low?: unknown };
  if (!r.ok || typeof d.text !== "string" || !d.text)
    throw new CloudError(typeof d.error === "string" && d.error ? d.error : `${name} couldn't answer right now. Your own models carry on.`, d.low === true);
  return { text: d.text, who, ms: typeof d.ms === "number" ? d.ms : 0 };
}
