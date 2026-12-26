/**
 * The manager behind Build (the owner, 2026-12-25: "it needs to think like a website developer but manager role so it
 * distributes task to other models in the forge ... then give the media back so the site can continue building").
 *
 * One request becomes a brief: what the page needs, the writing tasks in order, and the pictures or clip to make. Claude (or
 * ChatGPT) writes the brief at most once per chat, for a whole site; otherwise a local model does. The local models do all the work:
 * the coding model writes, ComfyUI on the RTX 5080 makes the pictures through its own queue, and each one goes into the
 * site as it's finished.
 */
import { cloudSafe, CLOUD_NAME, type CloudRoute } from "./brain";
import type { CloudWho } from "./brain-types";
import { fetchFor, MACHINE_LABEL, type Peer } from "./drive-link";
import { editPrompt, parseModelEdit, thinkingFor, type ModelEdit } from "./local-ai";
import { canPlan, plannerPeer, plansOn, type AskCloud } from "./planner";
import { brokenPictures, codeOnly, freeName, MAX_SLOTS, type Files, type Shape, type Slot } from "./site-media";
import { BLANK } from "./workspace";

export type Brief = { about: string; approach: string; tasks: string[]; pictures: Slot[] };

const MEDIA_WORD = /\b(images?|pictures?|photos?|pics?|visuals?|graphics?|illustrations?|artwork|media|banners?|backgrounds?|gallery|video|clip|animation|logo)\b/i;
const MANY = /\b(images|pictures|photos|pics|visuals|graphics|illustrations|gallery)\b/i;
const SITE_WORD = /\b(site|website|web ?page|landing|home ?page|web ?app|app|store|shop|portfolio|blog|redesign|rebuild|from scratch|professional|improve|better|finish|complete|whole|everything)\b/i;
const TWEAK = /\b(colou?rs?|font|text|title|heading|rename|spell\w*|typo|bigger|smaller|larger|bold|centre|center|align|spacing|padding|margin|border|round\w*|buttons?|move|remove|delete|hide|link|pink|blue|red|green|black|white|purple|orange|yellow|gold)\b/i;

const isBlank = (files: Files) => (files["index.html"] ?? "").trim() === BLANK["index.html"]!.trim() || !(files["index.html"] ?? "").trim();

/** "add a button" on an empty page is just that, not an order for a whole site. */
const SMALL_ASK = /^(?:please )?(?:add|change|make (?:it|the|this)|set|remove|fix|put)\b/i;
const isNewSite = (text: string, files: Files) => isBlank(files) && !(SMALL_ASK.test(text.trim()) && text.length < 60);

/** A whole site (several writing tasks, worth Claude's one look) or a big change to one. Pure + tested. */
export const isBig = (text: string, files: Files) => isNewSite(text, files) || (SITE_WORD.test(text) && text.length > 24 && !(TWEAK.test(text) && text.length < 90));

/** Small wording and colour changes go straight to the writer; anything else gets a brief first. Pure + tested. */
export function wantsBrief(text: string, files: Files): boolean {
  if (MEDIA_WORD.test(text) || isBig(text, files) || brokenPictures(files).length) return true;
  return !(TWEAK.test(text) && text.length < 140);
}

// ── the brief ───────────────────────────────────────────────────────────────────
const str = { type: "string" };
export const BRIEF_SCHEMA = {
  type: "object",
  properties: {
    about: str,
    approach: str,
    tasks: { type: "array", items: str, minItems: 1, maxItems: 3 },
    pictures: {
      type: "array",
      maxItems: MAX_SLOTS,
      items: {
        type: "object",
        properties: { name: str, kind: { type: "string", enum: ["picture", "video"] }, shows: str, alt: str, shape: { type: "string", enum: ["wide", "square", "tall"] }, where: str },
        required: ["name", "kind", "shows", "alt", "shape", "where"],
      },
    },
  },
  required: ["about", "approach", "tasks", "pictures"],
};

/** The page as the manager needs to see it: the words and structure, without the bulk. Pure + tested. */
export function outline(files: Files): string {
  if (isBlank(files)) return "(a new, empty project)";
  const html = (files["index.html"] ?? "").replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/gi, "").replace(/\s(?:class|style|id|on\w+)="[^"]*"/gi, "").replace(/\s+/g, " ");
  const have = Object.keys(files).filter((n) => n.startsWith("media/"));
  const gaps = brokenPictures(files);
  return [html.slice(0, 5000), have.length ? `Pictures it already has: ${have.join(", ")}` : "", gaps.length ? `Pictures that are missing or only grey boxes: ${gaps.join("; ")}` : ""].filter(Boolean).join("\n");
}

export const MANAGER = `You are the lead web developer and project manager of a small studio. The owner gives short, casual requests. Work out what they really want and what a finished, professional site needs, then hand out the work: a coding model writes the page, and an image model makes the pictures. The owner should never have to ask twice or spell out basics.
Answer in JSON only:
- about: what the site is about, in 3 to 10 words.
- approach: the design direction for the writer in under 90 words: sections in order, colours, mood, and the real wording for headline and buttons.
- tasks: the writing tasks in order. One task for a small change. For a whole new site 3, each building on the last and each covering page, style and script together (never split by file type): first the top bar, hero and main sections with real text and full styling; then more sections in the same look and the working features, named one by one; then a design polish of the whole page. Name the actual sections and features for this owner's business in each task. No placeholder pictures. The site is plain HTML, CSS and JavaScript in the browser: never plan a server, backend, database, email sending or payments.
- pictures: what the image model makes, chosen by you even when the owner doesn't mention pictures: a new site normally gets 3 to 5 (a wide hero, then products, people or places). Each needs name (short file name), kind, shows (one rich, concrete description for the image model: subject, setting, light, style, camera; never text or logos in the picture; each one is made alone by a model that knows nothing about the site, so repeat the subject's own culture, clothing and style in every one), alt, shape (wide, square or tall), where (its place on the page).
- When the owner asks for pictures, images or visuals in general, order 3 to 5 and have the task add sections that show them well.
- Use kind "video" only when the owner asks for a video or moving background, at most one.
- pictures is empty when the change needs none. Never order again what the site already has, unless asked. Always replace grey boxes.
Stay true to the owner's subject, faith and audience. Don't invent prices, reviews, phone numbers, addresses or people, and don't plan a testimonials section or a map unless the owner gives you what goes in it.`;

/** The writer's standing orders: what the owner would otherwise have to spell out every time. */
const STANDARD = `Work like a senior web designer: a finished page that looks designed, never a plain template.
- A new page has a top bar with the name and working section links, a full hero with the picture, headline, one line of text and a button, then 4 to 6 real sections (for example how it works in steps, a gallery or products as cards, why choose it, questions and answers, the main form), and a footer.
- CSS: colours as variables, one clear accent, generous spacing, large clean headings, cards with rounded corners and soft shadows, hover states, text over pictures sits on top (z-index: 2) and is always readable with a dark or light overlay. Sections fade up gently as they scroll in, with prefers-reduced-motion respected and everything visible if scripts fail.
- Rich, not minimal: each section has a heading, a line that explains it and its cards, steps or questions. A finished new page is usually over 120 lines of HTML and 200 of CSS.
- Good on a phone first, then on a computer. Every button and link does something real.
- Real, finished text everywhere, pop-ups included. No lorem ipsum, and never a note about what the text should say. Never invent an email address, phone number, price, review or award: leave it out.
- A form checks what was typed and shows a clear message on the page (no alert). Nothing is sent anywhere, so never say it was sent or received: say it's ready.`;

export const briefAsk = (text: string, files: Files, seen?: string) =>
  `${seen ? `What the owner's screenshot shows:\n${seen}\n\n` : ""}The site now:\n${outline(files)}\n\nThe owner asks: ${text.slice(0, 2000)}`;

const s = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

const NEW_SITE = [
  "Build the full page: top bar, hero, and the main sections this business needs, with real text and full styling.",
  "Add the sections still missing (how it works, questions and answers, why choose it) in the same look, and make every form and button work.",
  "Polish the design of the whole page: spacing, headings, cards, hover states, gentle scroll-in motion, phone layout.",
];

/** Contact details on the page that nobody gave: small models like to make them up. Pure + tested. */
export function inventedContacts(files: Files, known: string): string[] {
  const digits = (x: string) => x.replace(/\D/g, "");
  const words = (files["index.html"] ?? "").replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "").replace(/\splaceholder\s*=\s*("[^"]*"|'[^']*')/gi, "");
  const found = [...(words.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []), ...(words.match(/(?:\+|\(0|\b0)\d?[\d\s().\u2010-\u2015-]{8,}\d/g) ?? [])];
  return [...new Set(found.filter((x) => (x.includes("@") ? !known.toLowerCase().includes(x.toLowerCase()) : !digits(known).includes(digits(x)))))];
}

/**
 * Put right the style slips small models make that leave a page unusable: pop-ups that open by themselves (a display rule
 * beats the hidden attribute) and sections that fade in with a motion nobody defined, so they never appear. Pure + tested.
 */
export function settleStyles(files: Files): Files {
  const css = files["styles.css"] ?? "";
  const js = files["app.js"] ?? "";
  const all = `${files["index.html"] ?? ""}\n${css}`;
  const add: string[] = [];
  if (/<[^>]+\shidden[\s>=]/i.test(files["index.html"] ?? "") || /\.hidden\s*=[^=]|["']hidden["']\s*[,)]/.test(js)) if (!/\[hidden\]\s*\{/.test(all)) add.push("[hidden]{display:none!important}");
  const defined = new Set([...all.matchAll(/@(?:-webkit-)?keyframes\s+([\w-]+)/g)].map((m) => m[1]!));
  const plain = /^(?:\d|\.\d|ease|linear|infinite|forwards|backwards|both|none|alternate|normal|reverse|running|paused|steps|cubic-bezier|step-|var|inherit|initial|unset|calc|!)/;
  for (const m of css.matchAll(/animation(?:-name)?\s*:\s*([^;}]+)/g))
    for (const one of m[1]!.replace(/\([^)]*\)/g, "").split(",")) {
      const name = one.trim().split(/\s+/).find((w) => /^[a-z_-][\w-]*$/i.test(w) && !plain.test(w));
      if (!name || defined.has(name)) continue;
      defined.add(name);
      add.push(`@keyframes ${name}{from{opacity:0;transform:translateY(24px)}to{opacity:1;transform:none}}`);
    }
  // Scrolled into view, a section gets a class; without a style for it, it stays see-through.
  if (/IntersectionObserver/.test(js) && /opacity\s*:\s*0(?:\.0+)?\s*[;}!]/.test(css))
    for (const m of js.matchAll(/classList\.add\(\s*["']([\w-]+)["']/g)) if (!all.includes(`.${m[1]}`)) add.push(`.${m[1]}{opacity:1!important;transform:none!important}`);
  return add.length ? { "styles.css": `${css.trimEnd()}\n${[...new Set(add)].join("\n")}\n` } : {};
}

/** A model's brief, checked and made safe to use. Null when it isn't one. Pure + tested. */
export function readBrief(answer: unknown, files: Files, text: string): Brief | null {
  let d = answer as Record<string, unknown>;
  if (typeof answer === "string") {
    try {
      d = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  if (!d || typeof d !== "object") return null;
  const tasks = (Array.isArray(d["tasks"]) ? d["tasks"] : []).map((t) => s(t, 600).replace(/^task\s*\d+\s*[:.-]\s*/i, "")).filter((t) => t.length > 3).slice(0, isBig(text, files) ? 3 : 1);
  const approach = s(d["approach"], 1200);
  if (!tasks.length && !approach) return null;
  const about = s(d["about"], 100);
  const taken = new Set(Object.keys(files));
  const pictures: Slot[] = [];
  let clips = /\b(video|clip|animat\w+|moving)\b/i.test(text) ? 1 : 0;
  for (const p of (Array.isArray(d["pictures"]) ? d["pictures"] : []) as Record<string, unknown>[]) {
    const prompt = s(p?.["shows"], 700);
    if (!prompt || pictures.length >= MAX_SLOTS) continue;
    const kind = p["kind"] === "video" && clips-- > 0 ? "video" : "picture";
    const file = freeName(s(p["name"], 60) || s(p["alt"], 60) || "picture", taken, kind === "video" ? "mp4" : "jpg");
    taken.add(file);
    const where = s(p["where"], 120);
    pictures.push({ file, kind, prompt: about ? `${prompt.replace(/[.\s]+$/, "")}. Theme: ${about}.` : prompt, alt: s(p["alt"], 160) || prompt.slice(0, 100), shape: (["wide", "square", "tall"].includes(String(p["shape"])) ? p["shape"] : "square") as Shape, ...(where ? { where } : {}) });
  }
  // A new site always gets the full treatment, even from a model that planned too little.
  if (isNewSite(text, files)) tasks.splice(0, 3, ...NEW_SITE.map((t, i) => (tasks[i] ? `${t} The manager's notes: ${tasks[i]}` : t)));
  return { about, approach, tasks: tasks.length ? tasks : [text], pictures };
}

/** Ask a local model for the brief. */
export async function localBrief(o: { ollama: string; model: string; text: string; files: Files; seen?: string | undefined; signal?: AbortSignal; fetchFn?: typeof fetch; again?: boolean }): Promise<Brief | null> {
  const think = thinkingFor(o.model, 1600);
  const r = await (o.fetchFn ?? fetch)(`${o.ollama.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: o.signal ?? null,
    body: JSON.stringify({
      model: o.model,
      stream: false,
      keep_alive: "24h",
      format: BRIEF_SCHEMA,
      ...(think.think ? { think: think.think } : {}),
      options: { temperature: 0.4, num_predict: think.num_predict },
      messages: [
        { role: "system", content: MANAGER },
        { role: "user", content: briefAsk(o.text, o.files, o.seen) },
      ],
    }),
  });
  if (!r.ok) throw new Error(`Ollama HTTP ${r.status}`);
  const b = readBrief(((await r.json()) as { message?: { content?: string } }).message?.content ?? "", o.files, o.text);
  // A new site with hardly any pictures, or a request for pictures with none, is a slip: ask once more.
  const thin = (b?.pictures.length ?? 0) < (isNewSite(o.text, o.files) ? 3 : MANY.test(o.text) ? 2 : MEDIA_WORD.test(o.text) ? 1 : 0);
  return thin && !o.again ? ((await localBrief({ ...o, again: true }).catch(() => null)) ?? b) : b;
}

/** The kit that first understands a site brief. */
const SITE_KIT = [1, 9, 56];
const knowsSites = (v: string) => {
  const n = v.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((n[i] ?? 0) !== SITE_KIT[i]) return (n[i] ?? 0) > SITE_KIT[i]!;
  return true;
};

/** The computer whose Claude may write this brief: plans on, enough of the plan left, a whole site. Pure + tested. */
export function claudePeer(peers: Peer[] | undefined, big: boolean): Peer | null {
  if (!big || !plansOn()) return null;
  const p = plannerPeer(peers);
  return p && knowsSites(p.status.version) && canPlan(p) ? p : null;
}

export async function claudeBrief(o: { base: string; text: string; files: Files; seen?: string | undefined; signal: AbortSignal; fetchFn?: typeof fetch }): Promise<Brief | null> {
  const r = await (o.fetchFn ?? fetch)(`${o.base}/og/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.any([o.signal, AbortSignal.timeout(150_000)]),
    body: JSON.stringify({ idea: cloudSafe().hide(briefAsk(o.text, o.files, o.seen)), site: MANAGER }),
  });
  const d = (await r.json().catch(() => ({}))) as { site?: unknown };
  return r.ok && d.site ? readBrief(d.site, o.files, o.text) : null;
}

const BRIEF_SHAPE = `Answer with ONE JSON object and nothing else:
{"about": "", "approach": "", "tasks": ["1 to 3"], "pictures": [{"name": "", "kind": "picture" or "video", "shows": "", "alt": "", "shape": "wide" or "square" or "tall", "where": ""}]}`;

/** The brief from the first cloud plan in `routes` that manages it, and who that was. `missed`: who was asked but couldn't. Never throws. */
export async function cloudBrief(o: { routes: CloudRoute[]; peer: Peer | null; text: string; files: Files; seen?: string | undefined; signal: AbortSignal; ask: AskCloud; onTry?: (who: CloudWho) => void }): Promise<{ brief: Brief | null; by: string; missed: CloudWho[] }> {
  const missed: CloudWho[] = [];
  for (const r of o.routes) {
    if (o.signal.aborted) break;
    o.onTry?.(r.who);
    const name = CLOUD_NAME[r.who];
    try {
      let brief: Brief | null;
      if (r.via === "plan" && o.peer) brief = await claudeBrief({ base: o.peer.base, text: o.text, files: o.files, seen: o.seen, signal: o.signal, fetchFn: fetchFor(o.peer) });
      else {
        const safe = cloudSafe();
        const a = await o.ask(r.who, { why: "plan", system: `${MANAGER}\n\n${BRIEF_SHAPE}`, prompt: safe.hide(briefAsk(o.text, o.files, o.seen)), signal: o.signal });
        brief = readBrief(safe.show(a.text), o.files, o.text);
      }
      if (brief) return { brief, by: r.via === "plan" && o.peer ? `${name} on the ${MACHINE_LABEL[o.peer.id]}` : name, missed };
    } catch {
      // the next one tries
    }
    missed.push(r.who);
  }
  return { brief: null, by: "", missed };
}

/** One writing task by Claude or ChatGPT, after the local model failed it twice. Only the code goes: no pictures, addresses or keys. */
export async function cloudEdit(o: { who: CloudWho; request: string; files: Files; context?: string; system: string; signal: AbortSignal; ask: AskCloud }): Promise<ModelEdit> {
  const safe = cloudSafe();
  const code = Object.fromEntries(Object.entries(codeOnly(o.files)).map(([n, c]) => [n, safe.hide(c)]));
  const a = await o.ask(o.who, { why: "local_failed", system: safe.hide(o.system), prompt: editPrompt(safe.hide(o.request), code, o.context && safe.hide(o.context)), signal: o.signal });
  const edit = parseModelEdit(a.text);
  const files = Object.fromEntries(Object.entries(edit?.files ?? {}).filter(([n]) => ["index.html", "styles.css", "app.js"].includes(n)).map(([n, c]) => [n, safe.show(c)]));
  if (!edit || !Object.keys(files).length) throw new Error(`${CLOUD_NAME[o.who]}'s answer couldn't be used`);
  return { files, message: edit.message };
}

/** Pictures that were ordered but that the writer left off the page, as something to fix. Null when all are there. Pure + tested. */
export function leftOff(brief: Brief | null, files: Files): string | null {
  const code = ["index.html", "styles.css", "app.js"].map((n) => files[n] ?? "").join("\n");
  const off = (brief?.pictures ?? []).filter((p) => !code.includes(p.file));
  return off.length ? `These pictures were made for the page but aren't on it: ${off.map((p) => `${p.file} (${p.alt})`).join("; ")}. Add each one where it fits, with exactly that file name.` : null;
}

/** What the writer gets with task `i`. Pure + tested. */
export function taskFor(brief: Brief, i: number, text: string): { request: string; context: string } {
  const n = brief.tasks.length;
  const pics = brief.pictures.map((p) => `- ${p.kind === "video" ? `<video src="${p.file}" autoplay muted loop playsinline>` : `<img src="${p.file}" alt="${p.alt.replace(/"/g, "'")}">`} (${p.shape}${p.where ? `, for ${p.where}` : ""})`);
  return {
    request: n > 1 ? `${brief.tasks[i]}\n(Task ${i + 1} of ${n}. The owner asked: ${text.slice(0, 600)}. ${i ? "Keep everything already on the page and build on it. Give every file you change in full, including index.html when you add sections." : ""})` : `${text}${brief.tasks[0] && brief.tasks[0] !== text ? `\nWhat to do: ${brief.tasks[0]}` : ""}`,
    context: [
      brief.approach,
      pics.length
        ? `These are being made for the site right now. ${i ? "Keep each one on the page" : "Put every one on the page"}, with exactly these file names written out in full:\n${pics.join("\n")}\nUse object-fit: cover and max-width: 100%. Use no other new pictures and never a placeholder service, stock photo address or grey box.`
        : "Never use a placeholder service, stock photo address or grey box as a picture. Keep the media/ files the page already uses.",
      n > 1 ? STANDARD : "Write real, finished text (no lorem ipsum) and never invent contact details, prices or reviews. It must look good on a phone and a computer, and every button and link must do something.",
      "Plain HTML, CSS and JavaScript in index.html, styles.css and app.js only.",
    ].filter(Boolean).join("\n\n"),
  };
}

/** "3 pictures and a video". Pure + tested. */
export function countMedia(slots: Pick<Slot, "kind">[]): string {
  const v = slots.filter((x) => x.kind === "video").length;
  const p = slots.length - v;
  return [p ? `${p} picture${p === 1 ? "" : "s"}` : "", v ? (v === 1 ? "a video" : `${v} videos`) : ""].filter(Boolean).join(" and ");
}

/** What still needs a machine, and in plain words how it went. Pure + tested. */
export function mediaNote(made: Slot[], left: Slot[], why: string): string {
  if (!left.length) return `Made ${countMedia(made)} and put ${made.length === 1 ? "it" : "them"} in the site.`;
  return `${made.length ? `Made ${countMedia(made)}. ` : ""}Still to make: ${countMedia(left)}. The reason: ${why} A soft backdrop holds ${left.length === 1 ? "its" : "their"} place. Say "make the pictures" to try again.`;
}
