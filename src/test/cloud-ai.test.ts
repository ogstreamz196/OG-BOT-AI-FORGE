import { beforeEach, describe, expect, it, vi } from "vitest";
import { askCloud, cloudOn, cloudPeer, cloudReady, CloudError, cloudStatus, setCloudOn } from "@/lib/cloud-ai";
import type { Peer, peerFetch } from "@/lib/drive-link";

const yes = { ready: true, low: false, note: "80% left" };
const low = { ready: true, low: true, note: "Only 20% left" };
const no = { ready: false, low: false, note: "Claude is signed out on this computer." };
const peer = (id: "intel" | "pocket", cloud?: unknown, more: Record<string, unknown> = {}): Peer =>
  ({ id, base: `https://${id}`, remote: true, status: { cloud, ...more } }) as unknown as Peer;
const answers = (status: number, body: unknown) =>
  vi.fn<typeof peerFetch>(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));

describe("Claude and ChatGPT on the owner's plans", () => {
  beforeEach(() => {
    setCloudOn("claude", true);
    setCloudOn("chatgpt", true);
  });

  it("finds the signed-in PC, the one with more left first", () => {
    expect(cloudPeer([peer("pocket", { claude: no }), peer("intel", { claude: yes })], "claude")?.id).toBe("intel");
    expect(cloudPeer([peer("pocket", { claude: low }), peer("intel", { claude: yes })], "claude")?.id).toBe("intel");
    expect(cloudPeer([peer("pocket", { claude: yes }, { forge_off: true })], "claude")).toBeNull();
    expect(cloudPeer([peer("pocket")], "claude")).toBeNull(); // an older kit says nothing
    expect(cloudPeer(undefined, "chatgpt")).toBeNull();
  });

  it("sums up both PCs", () => {
    const s = cloudStatus([peer("pocket", { claude: no, chatgpt: low }), peer("intel", { claude: yes })]);
    expect(s.claude).toEqual(yes);
    expect(s.chatgpt).toEqual(low);
    expect(cloudStatus([peer("pocket", { claude: no })]).claude.note).toBe(no.note);
    expect(cloudStatus([]).chatgpt).toEqual({ ready: false, low: false, note: expect.stringContaining("ChatGPT isn't set up") });
  });

  it("is on until it's switched off", async () => {
    const peers = [peer("intel", { claude: yes, chatgpt: yes })];
    expect(cloudReady(peers)).toEqual(["claude", "chatgpt"]);
    setCloudOn("claude", false);
    expect([cloudOn("claude"), cloudOn("chatgpt")]).toEqual([false, true]);
    expect(cloudReady(peers)).toEqual(["chatgpt"]);
    const call = answers(200, { text: "x" });
    await expect(askCloud("claude", { prompt: "x", why: "plan" }, { peers, call })).rejects.toThrow(/switched off/);
    expect(call).not.toHaveBeenCalled();
  });

  it("asks that PC and returns the answer", async () => {
    const call = answers(200, { text: "A plan", who: "claude", ms: 1200 });
    const got = await askCloud("claude", { prompt: "Plan it", why: "plan", schema: { type: "object" } }, { peers: [peer("pocket"), peer("intel", { claude: yes })], call });
    expect(got).toEqual({ text: "A plan", who: "claude", ms: 1200 });
    const [to, path, init] = call.mock.calls[0]!;
    expect([to.base, path, init?.method]).toEqual(["https://intel", "/og/cloud", "POST"]);
    expect(JSON.parse(String(init?.body))).toEqual({ who: "claude", prompt: "Plan it", why: "plan", schema: { type: "object" } });
  });

  it("doesn't ask when the plan is low, signed out, or there's too much to send", async () => {
    const call = answers(200, { text: "x" });
    const ask = (cloud: unknown, prompt = "x") => askCloud("claude", { prompt, why: "plan" }, { peers: [peer("intel", cloud)], call }).catch((e: unknown) => e as CloudError);
    expect(await ask({ claude: low })).toMatchObject({ name: "CloudError", low: true, message: "Only 20% left" });
    expect(await ask({ claude: no })).toMatchObject({ low: false, message: no.note });
    expect(await ask({ claude: yes }, " ")).toMatchObject({ message: "There's nothing to ask." });
    expect(await ask({ claude: yes }, "x".repeat(60_001))).toMatchObject({ message: "That's too long for Claude." });
    expect(call).not.toHaveBeenCalled();
  });

  it("passes on what the PC says went wrong", async () => {
    const peers = [peer("intel", { chatgpt: yes })];
    const fail = (call: typeof peerFetch) => askCloud("chatgpt", { prompt: "x", why: "second_opinion" }, { peers, call }).catch((e: unknown) => e as CloudError);
    expect(await fail(answers(429, { error: "Used up", low: true }))).toMatchObject({ message: "Used up", low: true });
    expect(await fail(answers(502, "<html>"))).toMatchObject({ message: expect.stringContaining("ChatGPT couldn't answer"), low: false });
    expect(await fail(answers(200, {}))).toMatchObject({ message: expect.stringContaining("ChatGPT couldn't answer") });
    expect(await fail(async () => Promise.reject(new TypeError("network")))).toMatchObject({ message: expect.stringContaining("didn't answer") });
  });

  it("lets the owner stop it", async () => {
    const stop = new AbortController();
    const call: typeof peerFetch = async (_p, _path, init) => {
      stop.abort();
      init?.signal?.throwIfAborted();
      return new Response();
    };
    const got = askCloud("claude", { prompt: "x", why: "plan", signal: stop.signal }, { peers: [peer("intel", { claude: yes })], call });
    await expect(got).rejects.toMatchObject({ name: "AbortError" });
  });
});
