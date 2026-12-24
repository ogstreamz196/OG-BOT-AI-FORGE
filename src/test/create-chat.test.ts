import { describe, expect, it, vi } from "vitest";
import { askChat, ideaFrom, newMsg, parseReply, settle, sortMessage, systemPrompt, toolsAsked, toolsForIdea, toolStates, type Reply } from "@/lib/create-chat";

const on = toolStates({ ai: true, comfy: true, beast: true }, true);
const customer = toolStates({ ai: true, comfy: true, beast: false }, false);
const sort = (t: string) => {
  const s = sortMessage(t);
  return `${s.intent}/${s.how}/${s.tools.join("+")}`;
};

describe("sorting a message", () => {
  it.each(["hows it going", "hi", "hey og bot", "how are you", "thanks", "yes", "go ahead", "good morning"])("%s is just chat", (t) => expect(sort(t)).toBe("chat/clear/"));
  it.each([
    ["make me a picture of a red dragon", "image"],
    ["can you make me a picture of a dog?", "image"],
    ["please draw a red dragon", "image"],
    ["hey can you create a song about summer", "music"],
    ["build a website for my barber shop", "build"],
    ["make a music video about a road trip", "musicvideo"],
    ["make me a video of a fox in the snow", "video"],
    ["create a logo for my app", "image"],
    ["design an app icon with a fox", "image"],
    ["make a poster for my music video", "image"],
    ["make a picture of a man with a video camera", "image"],
    ["make a cover for my song", "image"],
    ["I want a picture of the moon", "image"],
    ["make a 3d model of my dog", "print3d"],
  ])("%s starts straight away", (t, tool) => expect(sort(t)).toBe(`create/clear/${tool}`));
  it("a described thing is a likely request", () => {
    expect(sort("a landing page for a coffee brand called OROVA")).toBe("create/likely/build");
    expect(sort("a lofi beat for late-night coding")).toBe("create/likely/music");
    expect(sort("a 60-second synthwave music video about a desert road trip")).toBe("create/likely/musicvideo");
  });
  it.each(["I want a trailer for my game", "I want a trailer with music", "make a video and a poster for my gig", "make me an advert", "make a website with a logo"])("%s is talked through", (t) => expect(sortMessage(t).intent).toBe("discuss"));
  it.each(["how do I make a song", "what can you make", "is my picture any good?", "make me a picture", "what's a good website?", "a bit tired today", "I love music", "make it", "I want music"])("%s never starts anything", (t) => {
    expect(sortMessage(t).intent).not.toBe("create");
  });
  it("finds every tool named, in order", () => {
    expect(toolsAsked("I want a trailer with music")).toEqual(["musicvideo", "music"]);
    expect(toolsAsked("a song with lyrics")).toEqual(["music"]);
    expect(toolsForIdea("I want a trailer for my game")).toEqual(["image", "music", "musicvideo"]);
  });
});

describe("tools", () => {
  it("customers never see D.EV tools, in the list, the prompt or a plan", () => {
    expect(customer.map((t) => t.id)).toEqual(["image", "music", "video", "musicvideo", "build"]);
    expect(systemPrompt(customer)).not.toMatch(/print3d|Print 3D/);
    expect(parseReply('{"intent":"discuss","reply":"ok","studio":"print3d","plan":[{"tool":"print3d","why":"x"},{"tool":"image","why":"y"}]}', customer)).toMatchObject({ studio: null, plan: [{ tool: "image" }] });
  });
  it("says what's off", () => {
    const off = toolStates({ ai: false, comfy: null, beast: false }, true);
    expect(Object.fromEntries(off.map((t) => [t.id, [t.ready, t.note]]))).toEqual({
      image: [null, "Checking"], music: [false, "Not ready: beast mode is off"], video: [false, "Not ready: beast mode is off"], musicvideo: [false, "Not ready: the AI engine is off"],
      build: [false, "Not ready: the AI engine is off"], print3d: [false, "Not ready: beast mode is off"],
    });
  });
});

describe("the model's reply", () => {
  it("keeps real tools only, once each", () => {
    const r = parseReply('```json\n{"intent":"discuss","reply":"Plan","studio":null,"plan":[{"tool":"image","why":"stills"},{"tool":"photoshop","why":"no"},{"tool":"image","why":"again"}]}\n```', on);
    expect(r).toEqual({ intent: "discuss", reply: "Plan", studio: null, plan: [{ tool: "image", why: "stills" }] });
  });
  it.each([
    ["Just words here.", "Just words here."],
    ['{"intent":"launch","reply":"Hello","studio":"image","plan":[]}', "Hello"],
    ['{"intent":"create","reply":"Cut off he', "Cut off he"],
    ["{broken", ""],
  ])("treats %s as plain chat", (raw, reply) => expect(parseReply(raw, on)).toEqual({ intent: "chat", reply, studio: null, plan: [] }));
  it("never lets the model claim a job started", () => {
    expect(parseReply('{"intent":"chat","reply":"Great idea! I\'ve started your trailer.","studio":null,"plan":[]}', on).reply).toBe("Great idea!");
    expect(parseReply('{"intent":"chat","reply":"I am creating it now","studio":null,"plan":[]}', on).reply).toMatch(/Nothing has started/);
  });
});

describe("what happens next", () => {
  const r = (x: Partial<Reply>): Reply => ({ intent: "create", reply: "ok", studio: "image", plan: [], ...x });
  const go = (reply: Reply, text: string, more = {}) => settle(reply, text, sortMessage(text), { chatMode: false, tools: on, idea: toolsForIdea(text), asked: 0, ...more });
  it("starts one clear thing in Auto; in Chat it waits as a plan", () => {
    expect(go(r({}), "a neon samurai in the rain")).toEqual({ do: "start", tool: "image" });
    expect(go(r({}), "a neon samurai in the rain", { chatMode: true })).toEqual({ do: "say", text: "ok", plan: [{ tool: "image", why: "" }] });
  });
  it("never starts from talk, a question, or a wrong guess at several tools", () => {
    for (const t of ["hows it going", "what can you make for me?", "I want a trailer with music", "samurai"]) expect(go(r({}), t).do).toBe("say");
    expect(go(r({ plan: [{ tool: "image", why: "" }, { tool: "music", why: "" }] }), "a neon samurai in the rain").do).toBe("say");
  });
  it("several named tools always give a plan with them all", () => {
    expect(go(r({ intent: "chat", reply: "Nice" }), "I want a trailer with music")).toEqual({ do: "say", text: "Nice", plan: [{ tool: "musicvideo", why: "" }, { tool: "music", why: "" }] });
  });
  it("asks first, then the plan is due after two questions", () => {
    const ask = r({ intent: "discuss", reply: "What kind of game?", studio: null });
    expect(go(ask, "I want a trailer for my game")).toMatchObject({ plan: [] });
    expect(go(ask, "I want a trailer for my game", { asked: 2 })).toMatchObject({ plan: [{ tool: "image" }, { tool: "music" }, { tool: "musicvideo" }] });
  });
});

it("the prompt is their own words about this idea", () => {
  const m = [newMsg("user", "a cat poster"), newMsg("assistant", "Opened", { done: true }), newMsg("user", "hi"), newMsg("user", "I want a trailer for my game"), newMsg("assistant", "What kind?"), newMsg("user", "A space racer."), newMsg("user", "yes")];
  expect(ideaFrom(m)).toBe("I want a trailer for my game. A space racer");
});

it("leaves the graphics card alone while something renders", async () => {
  const f = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ message: { content: '{"intent":"chat","reply":"Hi","studio":null,"plan":[]}' } })));
  const o = { signal: new AbortController().signal };
  await askChat("http://x", "llama3.2:3b", [newMsg("user", "hi"), newMsg("assistant", "off", { failed: true })], on, { ...o, spare: true });
  await askChat("http://x", "llama3.2:3b", [newMsg("user", "hi")], on, { ...o, spare: false });
  const [a, b] = f.mock.calls.map((c) => JSON.parse(String(c[1]!.body)));
  expect(a.options.num_gpu).toBe(0);
  expect(a.keep_alive).toBe("2m");
  expect(a.messages).toHaveLength(2);
  expect(b.options.num_gpu).toBeUndefined();
  f.mockRestore();
});
