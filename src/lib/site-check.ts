import { buildDoc, type Files } from "./workspace";
import { brokenPictures } from "./site-media";
import probeCode from "./site-probe.js?raw";

/**
 * Check a built site the way a developer would before saying "done": read the code for
 * mistakes, then use it like a visitor in a hidden sandbox: press the buttons, fill in the forms,
 * look at it on a phone. Used by the Build chat so OG BOT fixes its own mistakes before you see them.
 */

export type Issue = { kind: "syntax" | "runtime" | "missing" | "structure"; text: string };

/** Every id in the page, and the ones the code makes itself (`el.id = "x"`, id="x" in a template). */
const ids = (html: string, js = "") => new Set([...`${html}\n${js}`.matchAll(/\bid\s*=\s*["'`]?([\w-]+)/gi)].map((m) => m[1]!));

/** Problems you can see by reading the files (no running needed). */
export function staticIssues(files: Files): Issue[] {
  const out: Issue[] = [];
  const html = files["index.html"] ?? "";
  const css = files["styles.css"] ?? "";
  const js = files["app.js"] ?? "";
  if (!html.trim()) out.push({ kind: "structure", text: "index.html is empty, so the page shows nothing." });

  // JavaScript that doesn't even parse.
  if (js.trim()) {
    try {
      new Function(js);
    } catch (e) {
      out.push({ kind: "syntax", text: `app.js has a syntax error: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  // Inline scripts in the HTML too.
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)) {
    const code = m[1] ?? "";
    if (!code.trim()) continue;
    try {
      new Function(code);
    } catch (e) {
      out.push({ kind: "syntax", text: `A <script> in index.html has a syntax error: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  // Code looking for elements that don't exist.
  const have = ids(html, js);
  const wanted = new Set<string>();
  for (const m of js.matchAll(/getElementById\(\s*["'`]([\w-]+)["'`]\s*\)/g)) wanted.add(m[1]!);
  for (const m of js.matchAll(/querySelector(?:All)?\(\s*["'`]#([\w-]+)["'`]\s*\)/g)) wanted.add(m[1]!);
  for (const id of wanted) if (!have.has(id)) out.push({ kind: "missing", text: `app.js uses #${id}, but index.html has no element with id="${id}".` });

  // CSS braces.
  const open = (css.match(/{/g) ?? []).length;
  const close = (css.match(/}/g) ?? []).length;
  if (open !== close) out.push({ kind: "syntax", text: `styles.css has ${open} "{" but ${close} "}": a rule isn't closed.` });

  // Pictures that can't show: grey boxes, made-up addresses, files that aren't there.
  const gaps = brokenPictures(files);
  if (gaps.length) out.push({ kind: "missing", text: `${gaps.length} picture${gaps.length > 1 ? "s are" : " is"} missing or only a grey box (${gaps.slice(0, 4).join("; ")}).` });

  // Pages it links to that were never made.
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*["'](?:\.\/)?([\w-]+\.html)(?:#[^"']*)?["']/gi))
    if (!(m[1]! in files) && !out.some((i) => i.text.includes(`"${m[1]}"`))) out.push({ kind: "missing", text: `index.html links to "${m[1]}", but there is no such page. Make it a section of index.html and link to that.` });

  // Unbalanced main tags.
  for (const tag of ["div", "section", "main", "header", "footer", "nav", "form", "ul"]) {
    const o = (html.match(new RegExp(`<${tag}\\b`, "gi")) ?? []).length;
    const c = (html.match(new RegExp(`</${tag}>`, "gi")) ?? []).length;
    if (o !== c) out.push({ kind: "structure", text: `index.html opens <${tag}> ${o} time(s) but closes it ${c} time(s).` });
  }
  return out;
}

/** What the test did, for the "Checked" line. */
export type Tested = { pressed: number; forms: number };
export type SiteTest = { issues: Issue[]; did: Tested };

/** Puts code before the site's own. */
const first = (doc: string, code: string) =>
  /<head[^>]*>/i.test(doc) ? doc.replace(/<head[^>]*>/i, (h) => h + code) : doc.replace(/<html[^>]*>/i, (h) => h + code);

/**
 * The site for a sandboxed frame. The browser gives those no storage and throws when it's touched, which would break
 * sites that work fine once published, so they get storage that lasts as long as the page. The <base> keeps "#section"
 * links on the page: without it the browser opens the studio itself inside the frame.
 */
export const frameDoc = (files: Files) =>
  first(
    buildDoc(files),
    `<base href="about:srcdoc"><script>["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){var m={},s={getItem:function(k){return Object.prototype.hasOwnProperty.call(m,k)?m[k]:null},setItem:function(k,v){m[k]=String(v)},removeItem:function(k){delete m[k]},clear:function(){m={}},key:function(i){return Object.keys(m)[i]||null}};Object.defineProperty(s,"length",{get:function(){return Object.keys(m).length}});Object.defineProperty(window,n,{value:s})}})</script>`,
  );

type Said = { ogCheck?: string; issues?: unknown; did?: Partial<Tested>; index?: number; done?: boolean };

/** Open the site in a hidden, sandboxed frame of this width and use it like a visitor (site-probe.js). */
function visit(files: Files, width: number, phone: boolean, signal?: AbortSignal, timeoutMs = 15_000): Promise<SiteTest> {
  return new Promise((resolve) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts allow-forms");
    frame.setAttribute("aria-hidden", "true");
    frame.tabIndex = -1;
    frame.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:800px;opacity:0;pointer-events:none`;
    const found: string[] = [];
    const before: Tested = { pressed: 0, forms: 0 };
    let last: Tested = { pressed: 0, forms: 0 };
    let index = 0;
    let token = "";
    let loads = 0;
    let runs = 0;
    const open = (skip: number) => {
      before.pressed += last.pressed;
      before.forms += last.forms;
      last = { pressed: 0, forms: 0 };
      token = `og-check-${Math.random().toString(36).slice(2)}`;
      loads = 0;
      runs++;
      const probe = probeCode.replace("__OG_CFG__", () => JSON.stringify({ token, skip, phone }));
      frame.srcdoc = first(frameDoc(files), `<script>${probe}</script>`);
    };
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener("message", onMsg);
      signal?.removeEventListener("abort", finish);
      frame.remove();
      resolve({
        issues: found.slice(0, 8).map((text) => ({ kind: "runtime" as const, text })),
        did: { pressed: before.pressed + last.pressed, forms: before.forms + last.forms },
      });
    };
    const onMsg = (e: MessageEvent) => {
      const d = e.data as Said | null;
      if (e.source !== frame.contentWindow || d?.ogCheck !== token) return;
      for (const t of Array.isArray(d.issues) ? d.issues : []) if (typeof t === "string" && !found.includes(t)) found.push(t.slice(0, 300));
      last = { pressed: Number(d.did?.pressed) || 0, forms: Number(d.did?.forms) || 0 };
      index = Number(d.index) || 0;
      if (d.done) finish();
    };
    // A button that opens another page (a checkout, say) ends the visit there: come back and press the rest.
    frame.onload = () => {
      if (++loads < 2) return;
      if (runs < 6) open(index);
      else finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    window.addEventListener("message", onMsg);
    signal?.addEventListener("abort", finish);
    open(0);
    document.body.appendChild(frame);
  });
}

/** Everything wrong with the site: read it, then use it on a computer and on a phone. */
export async function checkSite(files: Files, signal?: AbortSignal): Promise<SiteTest> {
  const issues = staticIssues(files);
  const [big, small] = await Promise.all([visit(files, 1280, false, signal), visit(files, 390, true, signal)]);
  for (const i of [...big.issues, ...small.issues]) {
    // The same slip is often both read and seen: once is enough.
    if (!issues.some((x) => x.text === i.text)) issues.push(i);
  }
  return { issues: issues.slice(0, 12), did: { pressed: Math.max(big.did.pressed, small.did.pressed), forms: Math.max(big.did.forms, small.did.forms) } };
}

/** "opened it at computer and phone size, pressed 6 buttons and filled in 1 form". */
export function whatWasTested({ pressed, forms }: Tested): string {
  const n = (c: number, w: string) => `${c} ${w}${c === 1 ? "" : "s"}`;
  return ["opened it at computer and phone size", pressed ? `pressed ${n(pressed, "button")}` : "", forms ? `filled in ${n(forms, "form")}` : ""]
    .filter(Boolean)
    .join(", ")
    .replace(/, ([^,]*)$/, " and $1");
}

/** The follow-up request that asks the model to fix what the check found. */
export function fixRequest(issues: Issue[], original: string): string {
  return `Your last change ("${original.slice(0, 200)}") left these problems, found by testing the site. Fix all of them properly (never by deleting the button, link or feature) and keep everything else the same:\n${issues.map((i, n) => `${n + 1}. ${i.text}`).join("\n")}`;
}
