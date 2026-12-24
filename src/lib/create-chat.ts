/**
 * Conversation on the Create page (the owner, 2026-12-24, "Offline Forge, chat on the Create page"). Each message is sorted into
 * chat (just talk), discuss (an idea to talk through, or one that needs several tools) or create (one clear request).
 * A clear request starts straight away; a tool plan waits for Start; anything unsure is chat, so nothing starts on a guess.
 * The sorting here is plain rules first; a small local model answers the rest, and its reply is checked before it's used.
 */
import type { CreationKind } from "./creation";
import { thinkingFor } from "./local-ai";

export type MakeTool = "image" | "music" | "video" | "musicvideo" | "build" | "print3d";
export type Intent = "chat" | "discuss" | "create";
export type Studio = "image" | "song" | "video" | "website" | "print3d";
export type PlanStep = { tool: MakeTool; why: string; opened?: boolean };
export type Msg = {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  /** The tools this idea needs, in order, and the prompt they open with. */
  plan?: PlanStep[];
  idea?: string;
  /** OG BOT couldn't answer: shown with Try again, never sent to the model. */
  failed?: boolean;
  /** Something was opened for this: the next idea starts fresh. */
  done?: boolean;
};

/** The app's own making tools. `dev`: only in the D.EV view (the same flag as the tool in index.tsx). */
export const MAKE_TOOLS: Record<MakeTool, { label: string; does: string; beast: "needs" | "faster" | "no"; dev?: boolean }> = {
  image: { label: "Image Studio", does: "Makes still pictures, posters, logos and artwork", beast: "faster" },
  music: { label: "Song Studio", does: "Makes full songs with singing and a band, or instrumentals, from an idea or your own lyrics", beast: "needs" },
  video: { label: "Video Studio", does: "Makes videos from words or a photo, 5 seconds to 5 minutes, no song", beast: "needs" },
  musicvideo: { label: "Music Video Studio", does: "Writes and sings a song, films it scene by scene and joins it into one video", beast: "needs" },
  build: { label: "Build", does: "Builds websites and web apps with a live preview", beast: "no" },
  print3d: { label: "Print 3D", does: "Turns a photo into a 3D printer file", beast: "needs", dev: true },
};
export const BEAST_NOTE = { needs: "Needs beast mode", faster: "Faster in beast mode", no: "Works without beast mode" } as const;
const ORDER = Object.keys(MAKE_TOOLS) as MakeTool[];

export const STUDIO_TOOL: Record<Studio, MakeTool> = { image: "image", song: "music", video: "musicvideo", website: "build", print3d: "print3d" };
export const TOOL_KIND: Partial<Record<MakeTool, CreationKind>> = { image: "image", music: "song", video: "video", musicvideo: "video", build: "build" };

/** "Video" on Create: the one with a song, or the plain one. Pure + tested. */
export const videoTool = (text: string): "musicvideo" | "video" => (/\b(music videos?|lyric videos?|songs?|sing(?:s|ing|er)?|lyrics|rap)\b/i.test(text) ? "musicvideo" : "video");

/** What's switched on right now. null = still checking. */
export type Engines = { ai: boolean | null; comfy: boolean | null; beast: boolean };
export type ToolState = { id: MakeTool; ready: boolean | null; note: string };

/** The tools this person can use, each with whether it can work right now. Pure + tested. */
export function toolStates(e: Engines, dev: boolean): ToolState[] {
  return ORDER.filter((id) => dev || !MAKE_TOOLS[id].dev).map((id) => {
    const needs: [boolean | null, string][] =
      id === "image" ? [[e.comfy, "the image engine is off"]]
      : id === "music" || id === "video" ? [[e.beast, "beast mode is off"], [e.comfy, "the image engine is off"]]
      : id === "musicvideo" ? [[e.ai, "the AI engine is off"], [e.beast, "beast mode is off"], [e.comfy, "the image engine is off"]]
      : id === "build" ? [[e.ai, "the AI engine is off"]]
      : id === "print3d" ? [[e.beast, "beast mode is off"], [e.comfy, "the image engine is off"]]
      : [];
    const off = needs.find(([on]) => on === false);
    if (off) return { id, ready: false, note: `Not ready: ${off[1]}` };
    if (needs.some(([on]) => on === null)) return { id, ready: null, note: "Checking" };
    return { id, ready: true, note: "Ready" };
  });
}

// ── plain rules ─────────────────────────────────────────────────────────────────
const KIND_WORDS: [MakeTool, RegExp][] = [
  ["print3d", /\b(3d[- ]?(?:print(?:able|ed|ing|s)?|models?)|stl|3mf|figurine)\b/gi],
  ["musicvideo", /\b(music videos?|lyric videos?|films?|movies?|storyboards?|trailers?)\b/gi],
  ["video", /\b(videos?|clips?|animations?|reels?|footage|tiktoks?)\b/gi],
  ["build", /\b(web ?sites?|web ?pages?|landing pages?|home ?pages?|web ?apps?|apps?|online (?:store|shop)|dashboards?)\b/gi],
  ["music", /\b(songs?|music|tracks?|beats?|melod(?:y|ies)|tunes?|instrumentals?|jingles?|soundtracks?|lyrics)\b/gi],
  ["image", /\b(images?|pictures?|pics?|photos?|photographs?|illustrations?|drawings?|paintings?|artwork|art|logos?|posters?|wallpapers?|portraits?|icons?|thumbnails?|banners?|avatars?|album covers?|covers?)\b/gi],
];
/** Things that are always more than one tool's work. */
const BIG_RE = /\b(trailers?|adverts?|ads?|commercials?|promos?|campaigns?|short films?|films?|movies?|games?|brand kit)\b/i;
const BIG_TOOLS: MakeTool[] = ["image", "music", "musicvideo"];
const POLITE = String.raw`(?:(?:please|ok(?:ay)?|hey|hi|hello|yo|og ?b[o0]t|now|so|just|can you|could you|would you|will you|i want you to|i need you to|i'd like you to|let's|lets|go ahead and)[\s,!]+)*`;
const MAKE_RE = new RegExp(`^${POLITE}(make|create|generate|build|design|compose|write|produce|render|give me|do me|draw|paint|sketch|i(?:'d| would)? (?:want|need|like) (?:an?|some))\\b`, "i");
const DRAW_RE = new RegExp(`^${POLITE}(draw|paint|sketch)\\b`, "i");
const TALK_RE =
  /^(?:(?:hi|hiya|hey|hello|yo|sup|howdy)\b(?![\s,!]+(?:please|can|could|would|make|create|draw|build|i\b))|good (?:morning|afternoon|evening|night)|how'?s? (?:is |are )?(?:it|things|you|ya|life)|how are|what'?s up|wh?at up|you (?:ok|there|good)|thanks?|thank you|cheers|ta\b|nice|cool|great|lol|haha|bye|goodbye|see ya|love it|well done|good job)/i;
const ASK_RE = /^(what|whats|what's|how|why|who|when|where|which|is|are|am|do|does|did|should|would|will|can (?:i|we)|could (?:i|we)|tell me|explain|have you)\b/i;
const YES_RE = /^(yes|yeah|yep|yh|yup|sure|ok(ay)?|go|go ahead|go on|do it|start|start it|let'?s go|sounds good|perfect|make it|build it|create it)[\s.!]*(please|then|now)?[\s.!]*$/i;
const FILLER = /\b(a|an|the|some|my|me|us|of|for|about|with|and|please|to|it|this|that|i|you|og|b[o0]t|new|can|could|would|will|want|need|just|now|so|ok|okay|hey|hi|make|create|generate|build|design|compose|write|produce|render|give|do|draw|paint|sketch)\b/gi;

export const isYes = (t: string) => YES_RE.test(t.trim());
export const isTalk = (t: string) => TALK_RE.test(t.trim()) || t.trim().length < 3;
export const isQuestion = (t: string) => !MAKE_RE.test(t.trim()) && (ASK_RE.test(t.trim()) || /\?\s*$/.test(t));

/** The last tool word in a phrase ("app icon" is an icon, "website banner" is a banner). */
function lastKind(phrase: string): MakeTool | null {
  let best: { id: MakeTool; end: number; start: number } | null = null;
  for (const [id, re] of KIND_WORDS)
    for (const m of phrase.matchAll(re)) {
      const start = m.index;
      const end = start + m[0].length;
      if (!best || end > best.end || (end === best.end && start < best.start)) best = { id, end, start };
    }
  return best?.id ?? null;
}

/** Every tool the words ask for: the thing itself, then anything joined on with "with", "and", "plus". Pure + tested. */
export function toolsAsked(text: string): MakeTool[] {
  const t = text.replace(/\s+/g, " ").trim();
  const [head = "", ...rest] = t.split(/\b(?:with|and|plus|then|also)\b|[&+,;.]/i);
  const about = /\b(for|about|of|on|showing|called|named|where|that|featuring|based on|inspired by|in|from)\b/i;
  const out: MakeTool[] = [];
  const first = lastKind(head.split(about)[0] ?? "");
  if (first) out.push(first);
  // Joined on: only short pieces that name a thing, so "a man with a video camera on a hill" stays one picture.
  for (const part of rest) {
    const piece = (part.split(about)[0] ?? "").trim().split(" ").slice(0, 5).join(" ");
    const k = lastKind(piece);
    if (k && !out.includes(k) && /\b(?:videos?|music|songs?|tracks?|beats?|soundtracks?|jingles?|pictures?|images?|photos?|posters?|logos?|covers?|artwork|banners?|web ?sites?|web ?pages?|landing pages?|apps?|trailers?|animations?|clips?|films?|3d ?(?:print|model)\w*)$/i.test(piece)) out.push(k);
  }
  return out;
}

export type Sorted = {
  intent: Intent;
  /** clear: "make me…" with one tool. likely: "a landing page for…". unsure: ask the model. */
  how: "clear" | "likely" | "unsure";
  tools: MakeTool[];
};

/** What the plain rules make of a message. Only `clear` and `likely` may start something without the model. Pure + tested. */
export function sortMessage(text: string): Sorted {
  const t = text.trim();
  const tools = toolsAsked(t);
  const make = MAKE_RE.test(t);
  if (!make && isTalk(t) && !tools.length) return { intent: "chat", how: "clear", tools: [] };
  if (isYes(t)) return { intent: "chat", how: "clear", tools: [] };
  if (isQuestion(t)) return { intent: "chat", how: "unsure", tools };
  if (tools.length > 1 || (tools.length <= 1 && BIG_RE.test(t.split(/\b(for|about|of)\b/i)[0] ?? ""))) return { intent: "discuss", how: "clear", tools };
  if (/\bnot sure|don'?t know|maybe|thinking (?:of|about)|an? idea\b/i.test(t)) return { intent: "discuss", how: "unsure", tools };
  const tool = tools[0] ?? (DRAW_RE.test(t) ? "image" : null);
  // "make me a picture" says nothing about what's in it: that's a question for OG BOT to ask.
  const own = KIND_WORDS.find(([id]) => id === tool)?.[1];
  const about = /[a-z0-9]{2,}/i.test((own ? t.replace(own, " ") : t).replace(FILLER, " "));
  if (tool && about) {
    if (make) return { intent: "create", how: "clear", tools: [tool] };
    if (/^(an?|some)\s/i.test(t)) return { intent: "create", how: "likely", tools: [tool] };
  }
  return { intent: tool ? "discuss" : "chat", how: "unsure", tools: tool ? [tool] : [] };
}

/** Everything they've said about the current idea, in their own words: the prompt a studio opens with. Pure + tested. */
export function ideaFrom(messages: Msg[]): string {
  const from = messages.map((m) => Boolean(m.done)).lastIndexOf(true) + 1;
  const said = messages.slice(from).filter((m) => m.role === "user" && !isTalk(m.text) && !isYes(m.text) && !isQuestion(m.text)).map((m) => m.text.trim().replace(/[\s.]+$/, ""));
  return [...new Set(said)].join(". ").slice(-2000);
}

// ── the model ───────────────────────────────────────────────────────────────────
export const SYSTEM = `You are OG BOT, the friendly helper inside Offline Forge. Chat normally and keep replies short.
When the user describes something to make, ask at most two questions, then list the tools needed, in order, using only tools in the supplied list. Say plainly if a tool is missing or not ready.
Never say a job has started or finished unless the app has told you so.
A clear single request (intent "create") starts straight away, so do not ask for confirmation. A tool plan (intent "discuss") waits until the user presses Start.`;

/** What the model is told: who it is, the real tools and their state, and the exact reply shape. Pure + tested. */
export function systemPrompt(tools: ToolState[]): string {
  const list = tools.map((t) => `- ${t.id}: ${MAKE_TOOLS[t.id].label}. ${MAKE_TOOLS[t.id].does}. ${t.note}. ${BEAST_NOTE[MAKE_TOOLS[t.id].beast]}.`).join("\n");
  const studios = (Object.keys(STUDIO_TOOL) as Studio[]).filter((s) => tools.some((t) => t.id === STUDIO_TOOL[s]));
  return `${SYSTEM}

Tools (never name any other):
${list}

Reply with ONLY this JSON:
{"intent":"chat|discuss|create","reply":"text shown to the user","studio":"${studios.join("|")}|null","plan":[{"tool":"id from the list","why":"short reason"}]}
- chat: greetings, questions, small talk. studio null, plan [].
- discuss: an unclear idea, or one that needs several tools. Ask, or give the plan.
- create: one clear thing to make, one studio. A description of a scene, like "a fox in the snow, watercolour", is create with studio image.
- If unsure, use chat.`;
}

/** The reply shape, for Ollama to hold the model to. */
export function replySchema(tools: ToolState[]) {
  const studios = (Object.keys(STUDIO_TOOL) as Studio[]).filter((s) => tools.some((t) => t.id === STUDIO_TOOL[s]));
  return {
    type: "object",
    properties: {
      intent: { type: "string", enum: ["chat", "discuss", "create"] },
      reply: { type: "string" },
      studio: { anyOf: [{ type: "string", enum: studios }, { type: "null" }] },
      plan: { type: "array", items: { type: "object", properties: { tool: { type: "string", enum: tools.map((t) => t.id) }, why: { type: "string" } }, required: ["tool", "why"] } },
    },
    required: ["intent", "reply", "studio", "plan"],
  };
}

export type Reply = { intent: Intent; reply: string; studio: Studio | null; plan: PlanStep[] };

/** Check a model's answer. Anything that isn't the agreed shape is plain chat, and unknown tools are dropped. Pure + tested. */
export function parseReply(raw: string, tools: ToolState[]): Reply {
  const text = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  let o: Record<string, unknown> | null = null;
  if (a !== -1 && b > a) {
    try {
      o = JSON.parse(text.slice(a, b + 1)) as Record<string, unknown>;
    } catch {
      // cut off or malformed: plain chat below
    }
  }
  const words = typeof o?.["reply"] === "string" ? o["reply"].trim() : "";
  if (!o || !words || !["chat", "discuss", "create"].includes(String(o["intent"]))) {
    // Show words, never raw JSON.
    const cut = a === 0 ? /"reply"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text)?.[1]?.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1") : text;
    return { intent: "chat", reply: honest(words || cut?.trim() || ""), studio: null, plan: [] };
  }
  const can = new Set(tools.map((t) => t.id));
  const plan: PlanStep[] = [];
  for (const s of Array.isArray(o["plan"]) ? (o["plan"] as { tool?: unknown; why?: unknown }[]) : []) {
    const tool = s?.tool as MakeTool;
    if (can.has(tool) && !plan.some((p) => p.tool === tool)) plan.push({ tool, why: typeof s.why === "string" ? s.why.trim().slice(0, 140) : "" });
  }
  const studio = o["studio"] as Studio;
  const known = Object.hasOwn(STUDIO_TOOL, String(studio)) && can.has(STUDIO_TOOL[studio]);
  return { intent: o["intent"] as Intent, reply: honest(words), studio: known ? studio : null, plan };
}

/** Only the app knows whether something started, so a model's claim that it did is taken out. */
function honest(text: string): string {
  const kept = text
    .split(/(?<=[.!?])\s+/)
    .filter((s) => !/\b(?:I|we)(?:'ve| have|'m| am|'re| are)?(?: just| now| already)? (?:started|creat(?:ed|ing)|generat(?:ed|ing)|render(?:ed|ing)|finished|made|making|built|building|starting)\b/i.test(s) && !/\b(?:has|have) (?:started|finished|been (?:started|created|generated|made))\b/i.test(s))
    .join(" ")
    .trim();
  return kept || (text ? "Nothing has started yet. Tell me a bit more about what you want to make." : "");
}

export type Outcome = { do: "start"; tool: MakeTool } | { do: "say"; text: string; plan: PlanStep[] };

/**
 * What happens with the model's checked answer. It may only start one clear request, in Auto; everything else is said,
 * with a plan that waits for Start. `asked`: questions OG BOT has already put about this idea. Pure + tested.
 */
export function settle(r: Reply, text: string, sorted: Sorted, o: { chatMode: boolean; tools: ToolState[]; idea: MakeTool[]; asked: number }): Outcome {
  const can = (t: MakeTool) => o.tools.some((x) => x.id === t);
  const step = (tool: MakeTool, why = ""): PlanStep => ({ tool, why });
  let plan = r.plan;
  const one = r.studio ? STUDIO_TOOL[r.studio] : plan.length === 1 ? plan[0]!.tool : null;
  if (r.intent === "create" && one && plan.every((p) => p.tool === one) && sorted.intent !== "discuss" && !isQuestion(text) && !isTalk(text)) {
    if (!o.chatMode && text.trim().split(/\s+/).length >= 3) return { do: "start", tool: one };
    if (!plan.length) plan = [step(one)];
  }
  if (r.intent === "chat" && sorted.intent === "chat") return { do: "say", text: r.reply, plan: [] };
  // They named several tools, or have answered two questions: the plan is due, whatever the model left out.
  const due = sorted.tools.length > 1 ? sorted.tools : o.asked >= 2 || (o.asked === 1 && !r.reply.includes("?")) ? o.idea : [];
  for (const t of due) if (can(t) && !plan.some((p) => p.tool === t)) plan = [...plan, step(t)];
  return { do: "say", text: r.reply, plan };
}

/** The tools an idea needs when only the rules can say: what was named, or all three for a trailer or advert. */
export function toolsForIdea(idea: string): MakeTool[] {
  const named = toolsAsked(idea);
  return BIG_RE.test(idea) ? [...new Set([...BIG_TOOLS, ...named])] : named;
}

/** The last few turns, in the shape the model answers in. Failed answers aren't part of the talk. */
function turns(messages: Msg[]) {
  return messages
    .filter((m) => !m.failed)
    .slice(-10)
    .map((m) => ({ role: m.role, content: m.role === "user" ? m.text.slice(0, 2000) : JSON.stringify({ intent: m.plan?.length ? "discuss" : "chat", reply: m.text, studio: null, plan: (m.plan ?? []).map(({ tool, why }) => ({ tool, why })) }) }));
}

/**
 * Ask the small local model. `spare`: a render is using the graphics card, so answer on the processor instead
 * (`num_gpu: 0`) and let go of the memory soon after; the job is never touched.
 */
export async function askChat(base: string, model: string, messages: Msg[], tools: ToolState[], o: { spare: boolean; signal: AbortSignal }): Promise<Reply> {
  const { think, num_predict } = thinkingFor(model, 500);
  const res = await fetch(`${base.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: o.spare ? "2m" : "24h",
      ...(think ? { think } : {}),
      format: replySchema(tools),
      options: { temperature: 0.4, num_predict, ...(o.spare ? { num_gpu: 0 } : {}) },
      messages: [{ role: "system", content: systemPrompt(tools) }, ...turns(messages)],
    }),
    signal: o.signal,
  });
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  const d = (await res.json()) as { message?: { content?: string } };
  const r = parseReply(d.message?.content ?? "", tools);
  if (!r.reply && r.intent !== "create") throw new Error("empty answer");
  return r;
}

export const newMsg = (role: Msg["role"], text: string, more: Partial<Msg> = {}): Msg => ({
  id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `m-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  role, text, at: Date.now(), ...more,
});
