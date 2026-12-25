/**
 * Pictures and clips inside a site (the owner, 2026-12-25: "do this by adding jobs to the queue for forge to tackle and
 * then give the media back so the site can continue building").
 *
 * They are project files like any other, "media/<name>.jpg", holding a data URL. The code only ever says
 * `src="media/hero.jpg"`, so the writing model never reads picture data. The preview, exports and app builds put the real
 * thing in. Until a picture is made its file holds a soft backdrop that remembers what was asked for, so a site never
 * shows a grey box, and a picture that was stopped or failed is picked up again by the next request.
 */
export type Files = Record<string, string>;
export type Shape = "wide" | "square" | "tall";
export type Slot = { file: string; kind: "picture" | "video"; prompt: string; alt: string; shape: Shape; /** Its place on the page, for the writer. */ where?: string };

/** The most new pictures one request makes. */
export const MAX_SLOTS = 6;
const CODE = ["index.html", "styles.css", "app.js"] as const;

export const isMedia = (name: string) => name.startsWith("media/");
/** The files people and models read: everything but the pictures. */
export const codeOnly = (files: Files): Files => Object.fromEntries(Object.entries(files).filter(([n]) => !isMedia(n)));

// ── the backdrop shown while a picture is made ──────────────────────────────────
const WAITING = "data:image/svg+xml,";
const SIZE: Record<Shape, [number, number]> = { wide: [1344, 768], square: [1024, 1024], tall: [832, 1216] };
export const sizeOf = (s: Shape) => SIZE[s];

/** A soft backdrop that carries its own order (what to make). Pure + tested. */
export function waitingArt(slot: Slot): string {
  const [w, h] = SIZE[slot.shape];
  const order = JSON.stringify({ kind: slot.kind, prompt: slot.prompt, alt: slot.alt, shape: slot.shape }).replace(/[&<>]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice"><desc>${order}</desc><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#8b93b8" stop-opacity=".35"/><stop offset="1" stop-color="#c7a4c9" stop-opacity=".45"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/></svg>`;
  return WAITING + encodeURIComponent(svg).replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** What a waiting file asked for; null when the picture is already there. Pure + tested. */
export function orderOf(file: string, content: string | undefined): Slot | null {
  if (!content?.startsWith(WAITING)) return null;
  try {
    const d = JSON.parse(decodeURIComponent(content.slice(WAITING.length)).match(/<desc>([\s\S]*?)<\/desc>/)?.[1] ?? "") as Partial<Slot>;
    if (!d.prompt) return null;
    return { file, kind: d.kind === "video" ? "video" : "picture", prompt: d.prompt, alt: d.alt ?? "", shape: d.shape && d.shape in SIZE ? d.shape : "square" };
  } catch {
    return null;
  }
}

const usedIn = (files: Files, file: string) => CODE.some((n) => (files[n] ?? "").includes(file));
/** Everything the site shows that still has to be made. */
export const waiting = (files: Files): Slot[] =>
  Object.entries(files).flatMap(([n, c]) => {
    const s = isMedia(n) && usedIn(files, n) ? orderOf(n, c) : null;
    return s ? [s] : [];
  });

// ── one self-contained page ─────────────────────────────────────────────────────
/** The code files with the pictures inside them. `only`: just the waiting backdrops (a ZIP keeps the rest as real files). Pure + tested. */
export function inlineMedia(files: Files, only?: "waiting"): Files {
  if (!Object.keys(files).some(isMedia)) return files;
  const put = (code: string) =>
    code.replace(/(?:\.?\/)?(media\/[\w.-]+)/g, (as, name: string) => {
      const c = files[name];
      if (c === undefined) return as;
      const order = orderOf(name, c);
      if (only && !order) return as;
      return order?.kind === "video" ? "" : c;
    });
  const out: Files = only ? { ...files } : codeOnly(files);
  for (const n of CODE) if (out[n] !== undefined) out[n] = put(out[n]!);
  if (only) for (const n of Object.keys(out)) if (isMedia(n) && orderOf(n, out[n])) delete out[n];
  return out;
}

/** The bytes of a finished picture, for a ZIP. */
export const mediaBytes = (content: string) => content.match(/^data:[^,]*;base64,(.*)$/s)?.[1] ?? null;

// ── pictures the code asks for that don't exist ─────────────────────────────────
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32).replace(/-+$/, "") || "picture";
export function freeName(want: string, taken: Files | Set<string>, ext = "jpg"): string {
  const has = (n: string) => (taken instanceof Set ? taken.has(n) : n in taken);
  const base = `media/${slug(want.replace(/^media\//, "").replace(/\.\w{3,4}$/, ""))}`;
  let name = `${base}.${ext}`;
  for (let n = 2; has(name); n++) name = `${base}-${n}.${ext}`;
  return name;
}

/** Sites that only hand out grey boxes or random photos; models also invent addresses on the photo ones. */
const FAKE_HOST = /^(?:https?:)?\/\/(?:[\w-]+\.)*(?:placehold\.\w+|placeholder\.com|placeholder\.pics|placekitten\.com|placeimg\.com|dummyimage\.com|picsum\.photos|loremflickr\.com|unsplash\.com|pexels\.com|pixabay\.com|example\.(?:com|org|net)|yourdomain\.com|your-?site\.com)(?:[/:?#]|$)/i;
const PICTURE = /\.(?:png|jpe?g|webp|gif|avif|svg)(?:[?#].*)?$/i;
const CLIP = /\.(?:mp4|webm|mov)(?:[?#].*)?$/i;

/** An address that will never show a picture: empty, a placeholder service, or a file that isn't in the project. */
function broken(ref: string, files: Files, inImg: boolean): boolean {
  const r = ref.trim();
  if (/\$\{|\{\{/.test(r) || /^(?:data|blob):/i.test(r)) return false;
  if (!r || r === "#" || r === "about:blank") return inImg;
  if (FAKE_HOST.test(r)) return true;
  if (/^(?:https?:)?\/\//i.test(r)) return false;
  return (inImg || PICTURE.test(r) || CLIP.test(r)) && !(r.replace(/^\.?\//, "") in files);
}

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i"));
const attrText = (tag: string, name: string) => {
  const m = attr(tag, name);
  return (m?.[1] ?? m?.[2] ?? "").trim();
};
const IMG = /(<img\b[^>]*>)/gi;
/** Any quoted address or url(…) in the code. */
const REF = /(["'`]|url\(\s*["']?)((?:https?:)?\/\/[^"'`)\s]+|[\w./%-]+\.(?:png|jpe?g|webp|gif|avif|svg|mp4|webm|mov))(?=["'`)\s])/gi;
/** A name for a download or an upload is not a picture on the page. */
const NOT_SHOWN = /(?:download|accept|filename|toBlob|File\()[\w\s=:,.()[\]"'`]{0,12}$/i;

const words = (ref: string) =>
  decodeURIComponent((ref.match(/[?&]text=([^&#]+)/i)?.[1] ?? ref.split(/[?#]/)[0]!.split("/").pop() ?? "").replace(/%(?![0-9a-f]{2})/gi, ""))
    .replace(/\.\w{3,4}$/, "")
    .replace(/[+_-]+/g, " ")
    .replace(/\b\d+(?:x\d+)?\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Pictures on the page that can't show. Used by the tester. Pure + tested. */
export function brokenPictures(files: Files): string[] {
  const out = new Set<string>();
  visit(files, (ref, alt) => {
    out.add(alt || words(ref) || "no description");
    return null;
  });
  return [...out];
}

/** Walk every broken picture; the callback may give the address to use instead. */
function visit(files: Files, use: (ref: string, alt: string, where: "img" | "code", clip: boolean) => string | null): Files {
  const out: Files = {};
  for (const n of CODE) {
    const code = files[n];
    if (!code) continue;
    // Picture tags first, then every other address between them.
    const next = code.split(IMG).map((part, i) => (i % 2 ? inTag(part) : inCode(part))).join("");
    if (next !== code) out[n] = next;
  }
  return out;

  function inTag(tag: string): string {
      const src = attr(tag, "src");
      const ref = src ? (src[1] ?? src[2] ?? "") : null;
      if (ref === null || !broken(ref, files, true)) return tag;
      const to = use(ref, attrText(tag, "alt"), "img", false);
      return to === null ? tag : tag.replace(src![0], () => ` src="${to}"`).replace(/\ssrcset\s*=\s*(?:"[^"]*"|'[^']*')/i, "");
  }
  function inCode(code: string): string {
    return code.replace(REF, (all, open: string, ref: string, at: number) => {
      if (!broken(ref, files, false) || (!PICTURE.test(ref) && !CLIP.test(ref) && !/^url/i.test(open) && !/\/\/(?:\w+\.)*(?:place|dummy|picsum|lorem|images\.|source\.)/i.test(ref))) return all;
      if (NOT_SHOWN.test(code.slice(Math.max(0, at - 24), at))) return all;
      const to = use(ref, "", "code", CLIP.test(ref));
      return to === null ? all : open + to;
    });
  }
}

/**
 * Give every picture the code asks for a real file: the manager's own orders where the names match, otherwise a new order
 * made from the picture's description. Returns the changed files, with a backdrop in place of each. Pure + tested.
 */
export function orderMissing(files: Files, planned: Slot[], about: string): Files {
  const added: Files = {};
  const made: Slot[] = [];
  const byRef = new Map<string, string>();
  const add = (s: Slot) => ((added[s.file] = waitingArt(s)), made.push(s), s.file);
  // The orders the code already uses by their exact names.
  for (const s of planned) if (!(s.file in files) && usedIn(files, s.file)) add(s);
  const patch = visit({ ...files, ...added }, (ref, alt, where, clip) => {
    const key = `${ref}|${alt}`;
    const had = byRef.get(key) ?? (where === "code" ? byRef.get(ref) : undefined);
    if (had && !(where === "img" && !alt)) return had;
    const stem = slug(ref.split("/").pop()!.replace(/\.\w{3,4}$/, ""));
    const order = planned.find((s) => !(s.file in added) && !(s.file in files) && s.file.replace(/^media\/|\.\w+$/g, "") === stem);
    let file: string;
    if (order) file = add(order);
    else if (made.length >= MAX_SLOTS) file = made.filter((s) => (s.kind === "video") === clip)[byRef.size % MAX_SLOTS]?.file ?? made[0]!.file;
    else {
      const what = alt || words(ref) || "a welcoming hero picture";
      const wide = clip || where === "code" ? /url|hero|banner|header|background|bg/i.test(ref) || clip : /hero|banner|header|background/i.test(`${ref} ${alt}`);
      file = add({
        file: freeName(alt || words(ref) || "picture", { ...files, ...added }, clip ? "mp4" : "jpg"),
        kind: clip ? "video" : "picture",
        prompt: about && !what.toLowerCase().includes(about.toLowerCase()) ? `${what}. For a website about: ${about}` : what,
        alt: alt || what,
        shape: wide ? "wide" : "square",
      });
    }
    byRef.set(key, file);
    byRef.set(ref, file);
    return file;
  });
  return { ...patch, ...added };
}

/** Move pictures pasted into the code as data into files of their own, so no model has to read them. Pure + tested. */
export function unembed(files: Files): Files {
  const added: Files = {};
  const out: Files = {};
  for (const n of CODE) {
    const code = files[n];
    if (!code || code.length < 4000) continue;
    const next = code.replace(/data:(image|video)\/(png|jpe?g|webp|gif|avif|mp4|webm);base64,[A-Za-z0-9+/=]{3000,}/g, (url, _kind: string, type: string) => {
      const same = Object.entries({ ...files, ...added }).find(([k, v]) => isMedia(k) && v === url)?.[0];
      if (same) return same;
      const name = freeName("added", { ...files, ...added }, type.replace("jpeg", "jpg"));
      added[name] = url;
      return name;
    });
    if (next !== code) out[n] = next;
  }
  return { ...out, ...added };
}
