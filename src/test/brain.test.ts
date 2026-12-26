import { afterEach, describe, expect, it, vi } from "vitest";
import { askWorker, brainOf, cloudRoutes, cloudSafe, queueHome, smallJob, whoDoes, workerPeer } from "@/lib/brain";
import type { BrainView } from "@/lib/brain-types";
import type { Peer } from "@/lib/drive-link";
import { cloudBrief, cloudEdit } from "@/lib/site-manager";
import { imageQueueBody, queueLine, sendToQueue } from "@/lib/print3d";

const peer = (id: "intel" | "pocket", status: object = {}) => ({ id, base: `https://${id}`, remote: true, status: { tier: "handheld", hardware: {}, ...status } }) as unknown as Peer;
const view = (leader: "intel" | "pocket", me: string, mode: BrainView["mode"]): BrainView => ({ leader, me, leads: leader === me, mode, since: 1, why: "said so", workers: [] });
const docked = { tier: "ultra", hardware: { rtx5080: true } };
const yes = { ready: true, low: false, note: "" };
const no = { ready: false, low: false, note: "" };

afterEach(() => vi.useRealTimers());

describe("who is in charge", () => {
  it("believes the PC that leads", () => {
    const b = view("pocket", "pocket", "beast");
    expect(brainOf({ peers: [peer("intel", { brain: view("pocket", "intel", "beast") }), peer("pocket", { brain: b })] })).toBe(b);
    // Just docked: both still say they lead. The one with the card counts.
    expect(brainOf({ peers: [peer("intel", { brain: view("intel", "intel", "intel") }), peer("pocket", { brain: b })] })?.leader).toBe("pocket");
    // Only the follower answers: it still says who leads.
    expect(brainOf({ peers: [peer("intel", { brain: view("pocket", "intel", "beast") })] })?.leader).toBe("pocket");
  });
  it("works it out for older kits", () => {
    expect(brainOf({ peers: [peer("intel"), peer("pocket", docked)] })).toMatchObject({ leader: "pocket", mode: "beast", workers: ["intel"] });
    expect(brainOf({ peers: [peer("intel"), peer("pocket")] })).toMatchObject({ leader: "intel", mode: "intel" });
    expect(brainOf({ peers: [peer("intel"), peer("pocket", { ...docked, forge_off: true })] })?.leader).toBe("intel");
    expect(brainOf({ peers: [peer("pocket")] })).toMatchObject({ leader: "pocket", mode: "solo" });
    expect(brainOf({ peers: [] })).toBeNull();
    expect(brainOf({})).toBeNull();
  });
  it("keeps the job list with the PC in charge, or the Intel on older kits", () => {
    expect(queueHome({ peers: [peer("intel"), peer("pocket", docked)] })?.id).toBe("intel");
    expect(queueHome({ peers: [peer("intel"), peer("pocket", { ...docked, brain: view("pocket", "pocket", "beast") })] })?.id).toBe("pocket");
    expect(queueHome({ peers: [peer("pocket")] })).toBeNull();
  });
});

describe("who does a job", () => {
  const cloud = { status: { claude: yes, chatgpt: yes } };
  it("keeps work on the owner's own models", () => {
    expect(whoDoes("chat", cloud).where).toBe("leader");
    expect(whoDoes("build", cloud).where).toBe("leader");
    expect(whoDoes("plan", cloud).where).toBe("leader"); // a small change
  });
  it("gives small jobs to the Intel only while the card is busy", () => {
    expect(whoDoes("helper", { busy: true, worker: true }).where).toBe("worker");
    expect(whoDoes("helper", { busy: false, worker: true }).where).toBe("leader");
    expect(whoDoes("helper", { busy: true }).where).toBe("leader");
  });
  it("lets media wait for the card", () => {
    expect(whoDoes("media", { docked: true }).where).toBe("leader");
    expect(whoDoes("media", {})).toEqual({ where: "wait", why: "It starts when the RTX 5080 is docked." });
  });
  it("plans with Claude, then ChatGPT, then the local models", () => {
    expect(whoDoes("plan", { big: true, ...cloud }).where).toBe("claude");
    expect(whoDoes("plan", { big: true, status: { claude: { ...yes, low: true }, chatgpt: yes } }).where).toBe("chatgpt");
    expect(whoDoes("plan", { big: true, ...cloud, on: (w) => w !== "claude" }).where).toBe("chatgpt");
    expect(whoDoes("plan", { big: true, status: { claude: no, chatgpt: no } }).where).toBe("leader");
    expect(whoDoes("plan", { big: true, status: null }).where).toBe("leader");
  });
  it("uses an older kit's planner for plans only, never when its allowance is low or it's switched off", () => {
    expect(cloudRoutes("plan", { planner: true, status: { claude: no, chatgpt: yes } })).toEqual([{ who: "claude", via: "plan" }, { who: "chatgpt", via: "ask" }]);
    expect(cloudRoutes("local_failed", { planner: true })).toEqual([]);
    expect(cloudRoutes("plan", { planner: true, low: true })).toEqual([]);
    expect(cloudRoutes("plan", { planner: true, on: () => false })).toEqual([]);
  });
  it("asks the one the owner named for a second opinion, and nobody else", () => {
    expect(whoDoes("second_opinion", { ...cloud, ask: "chatgpt" }).where).toBe("chatgpt");
    expect(whoDoes("second_opinion", { status: { claude: yes, chatgpt: no }, ask: "chatgpt" }).where).toBe("leader");
  });
});

describe("small jobs on the Intel", () => {
  const intel = peer("intel", { worker: { waiting: 0, doing: null, done_today: 0 } });
  const body = { kind: "title" as const, prompt: "name it" };
  const onLeader = vi.fn(async () => "from the leader");
  const server = (...answers: object[]) => {
    const calls: string[] = [];
    const send = (async (_p: unknown, path: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      return Response.json(init?.method === "DELETE" ? {} : (answers.length > 1 ? answers.shift() : answers[0]));
    }) as never;
    return { calls, send };
  };
  it("waits for the answer", async () => {
    const s = server({ id: "w1", state: "waiting" }, { id: "w1", state: "working" }, { id: "w1", state: "done", text: " Blue car " });
    expect(await askWorker(intel, body, { onLeader, send: s.send, every: 1 })).toBe("Blue car");
    expect(s.calls).toEqual(["POST /og/work", "GET /og/work/w1", "GET /og/work/w1"]);
    expect(onLeader).not.toHaveBeenCalled();
  });
  it("goes to the leader when the Intel can't, is too slow or is too old", async () => {
    expect(await askWorker(intel, body, { onLeader, send: server({ id: "w1", state: "failed", error: "x" }).send, every: 1 })).toBe("from the leader");
    const slow = server({ id: "w2", state: "working" });
    expect(await askWorker(intel, body, { onLeader, send: slow.send, every: 1, within: 15 })).toBe("from the leader");
    expect(slow.calls.at(-1)).toBe("DELETE /og/work/w2");
    expect(await askWorker(intel, body, { onLeader, send: (async () => new Response("", { status: 404 })) as never })).toBe("from the leader");
  });
  it("Stop cancels it there and starts nothing else", async () => {
    onLeader.mockClear();
    const ac = new AbortController();
    const s = server({ id: "w3", state: "working" });
    const p = askWorker(intel, body, { onLeader, send: s.send, every: 5, signal: ac.signal });
    setTimeout(() => ac.abort(), 12);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(s.calls).toContain("DELETE /og/work/w3");
    expect(onLeader).not.toHaveBeenCalled();
  });
  it("is only asked while the docked Pocket is busy", async () => {
    expect(workerPeer({ peers: [intel, peer("pocket")] })).toBeNull(); // the Intel is in charge itself
    expect(workerPeer({ peers: [intel, peer("pocket", docked)] })?.id).toBe("intel");
    expect(await smallJob({ peers: [intel, peer("pocket", docked)] }, false, body, async () => "leader")).toBe("leader");
  });
});

describe("what may leave the home", () => {
  it("hides picture data, PC addresses and keys, and puts them back", () => {
    const code = `<img src="data:image/png;base64,AAAA"> fetch("http://192.168.1.7:11501/x") https://a-b.trycloudflare.com/y http://127.0.0.1:11500 sk-abcdefghijklmnop1234 eyJhbGciOiJIUzI1NiJ9.abc.def`;
    const safe = cloudSafe();
    const out = safe.hide(code);
    expect(out).not.toMatch(/base64|192\.168|trycloudflare|127\.0|sk-abc|eyJ/);
    expect(safe.show(out)).toBe(code);
    expect(safe.hide("Prices from 10.99, call 020 7946 0000")).toBe("Prices from 10.99, call 020 7946 0000");
  });

  it("a whole-site brief: the next service tries, and it says who did it", async () => {
    const sent: string[] = [];
    const ask = async (who: "claude" | "chatgpt", o: { prompt: string }) => {
      sent.push(o.prompt);
      return { text: who === "claude" ? "sorry" : JSON.stringify({ about: "dolls", approach: "soft", tasks: ["Build it"], pictures: [] }), who, ms: 1 };
    };
    const files = { "index.html": "<h1>Dolls</h1>", "media/a.jpg": "data:image/jpeg;base64,SECRETPICTURE" };
    const o = { peer: null, text: "make a complete doll shop website", files, signal: new AbortController().signal, ask };
    const got = await cloudBrief({ ...o, routes: [{ who: "claude", via: "ask" }, { who: "chatgpt", via: "ask" }] });
    expect([got.by, got.missed, got.brief?.about]).toEqual(["ChatGPT", ["claude"], "dolls"]);
    expect(sent.join()).not.toContain("SECRETPICTURE");
    expect(await cloudBrief({ ...o, routes: [{ who: "claude", via: "ask" }] })).toMatchObject({ brief: null, missed: ["claude"] });
  });

  it("a writing task the local model failed: code only, and only code comes back", async () => {
    let prompt = "";
    const ask = async (who: "claude" | "chatgpt", o: { prompt: string }) => {
      prompt = o.prompt;
      return { text: JSON.stringify({ files: { "app.js": 'fetch("[[kept-1]]/x")', "media/a.jpg": "no", "secret.env": "no" }, message: "Done" }), who, ms: 1 };
    };
    const edit = await cloudEdit({ who: "claude", request: "fix it", system: "s", signal: new AbortController().signal, ask, files: { "app.js": 'fetch("http://localhost:3000/x")', "media/a.jpg": "data:image/jpeg;base64,PIC" } });
    expect(prompt).not.toMatch(/PIC|localhost/);
    expect(edit).toEqual({ files: { "app.js": 'fetch("http://localhost:3000/x")' }, message: "Done" });
  });
});

describe("pictures in the job list", () => {
  it("sends the picture's own graph and explains an older kit", async () => {
    const body = imageQueueBody({ title: "red fox", graph: { "1": {} }, session: "s1" });
    expect(body).toEqual({ kind: "image", title: "red fox", graph: { "1": {} }, session: "s1" });
    const old = (async () => Response.json({ error: "kind must be print or video" }, { status: 400 })) as unknown as typeof fetch;
    await expect(sendToQueue("https://intel", body, old)).rejects.toThrow(/can't take pictures yet/);
    expect(queueLine({ id: "1", kind: "image", title: "x", state: "done" })).toBe("Finished");
  });
});
