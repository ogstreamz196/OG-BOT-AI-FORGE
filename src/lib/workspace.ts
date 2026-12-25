import { useSyncExternalStore } from "react";
import hubHtml from "@/projects/og-bot-hub-starter/index.html?raw";
import hubCss from "@/projects/og-bot-hub-starter/styles.css?raw";
import hubJs from "@/projects/og-bot-hub-starter/app.js?raw";
import { mobileStubs } from "./mobile-stubs";
import { WEB_TEMPLATES } from "./web-templates";
import { connectors } from "./connectors";
import { withPoweredBy } from "./powered-by";
import { inlineMedia, orderOf } from "./site-media";

/**
 * Shared workspace store: the single source of truth for the files open in the
 * Workbench. The Agent console mutates it via /scaffold and /edit, and the
 * Workbench re-renders from it. Lives at module scope so state survives tab
 * switches (the studio unmounts inactive tabs).
 */

export type Files = Record<string, string>;
export type Workspace = { project: string; files: Files; active: string; rev: number };

export const BLANK: Files = {
  "index.html": `<div class="app">
  <h1>Hello from OG-BOT</h1>
  <p>Edit the code — the preview updates live.</p>
  <button onclick="this.textContent='Clicked ✓'">Tap me</button>
</div>`,
  "styles.css": `body{margin:0;font-family:system-ui;background:#0b0f1e;color:#e6e9f5}
.app{padding:32px;text-align:center}
h1{color:#fff;letter-spacing:.02em}
button{background:#3d5afe;color:#fff;border:0;padding:12px 20px;border-radius:6px;font-size:16px}`,
  "app.js": `console.log("OG-BOT preview ready");`,
};

export const TEMPLATES: Record<string, Files> = {
  "og-bot-hub-starter": { "index.html": hubHtml, "styles.css": hubCss, "app.js": hubJs },
  "blank-app": BLANK,
  // Repository-ready mobile scaffolding baked in (Capacitor + Expo + android/ios).
  "mobile-ready": { ...BLANK, ...mobileStubs() },
  // Ready-made website starters composed from the section library.
  ...WEB_TEMPLATES,
};

/** Projects the user (or agent) has created this session, keyed by name. */
const projects: Record<string, Files> = { ...TEMPLATES };

// Start on a clean canvas so "describe a change" in the AI builder works
// immediately; the OG-BOT HUB sample is one /scaffold away.
let state: Workspace = {
  project: "blank-app",
  files: { ...TEMPLATES["blank-app"]! },
  active: "index.html",
  rev: 0,
};
const listeners = new Set<() => void>();
/** When each project last changed, so a chat from another device knows whose version is newer. */
const changedAt: Record<string, number> = {};

// Saved in this browser so projects and edits survive reloads (localStorage).
const WS_KEY = "og-workspace-v1";
let hydrated = false;

/** False when the browser had no room for the last change. */
let saved = true;
function save() {
  saved = false;
  try {
    // Only projects that differ from the built-in templates need saving.
    const changed: Record<string, Files> = {};
    for (const [name, files] of Object.entries(projects))
      if (files !== TEMPLATES[name]) changed[name] = files;
    localStorage.setItem(
      WS_KEY,
      JSON.stringify({ project: state.project, active: state.active, projects: changed, at: changedAt }),
    );
    saved = true;
  } catch {
    /* storage unavailable (private mode / blocked): keep working in memory */
  }
}

function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = localStorage.getItem(WS_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as {
      project?: string;
      active?: string;
      projects?: Record<string, Files>;
      at?: Record<string, number>;
    };
    Object.assign(projects, saved.projects ?? {});
    Object.assign(changedAt, saved.at ?? {});
    const name = saved.project && projects[saved.project] ? saved.project : state.project;
    const files = { ...projects[name]! };
    const active = saved.active && saved.active in files ? saved.active : "index.html";
    state = { project: name, files, active, rev: state.rev + 1 };
    listeners.forEach((l) => l());
  } catch {
    /* corrupt or unavailable: start fresh */
  }
}

// Undo / redo for every change (AI edits, sections, theme, typing), per project, this session.
const HISTORY_MAX = 40;
const past: Record<string, Files[]> = {};
const future: Record<string, Files[]> = {};
let lastTyping = { file: "", at: 0 };

/** Remember the files as they are now, before a change. Typing in one file is grouped. */
function remember(typingIn?: string) {
  const now = Date.now();
  if (typingIn && lastTyping.file === typingIn && now - lastTyping.at < 1500) {
    lastTyping.at = now;
    return;
  }
  lastTyping = typingIn ? { file: typingIn, at: now } : { file: "", at: 0 };
  const stack = (past[state.project] ??= []);
  stack.push(state.files);
  if (stack.length > HISTORY_MAX) stack.shift();
  future[state.project] = [];
}

function set(next: Partial<Workspace>) {
  const files = state.files;
  state = { ...state, ...next, rev: state.rev + 1 };
  if (next.files && !next.project && files !== next.files) changedAt[state.project] = Date.now();
  projects[state.project] = state.files;
  save();
  listeners.forEach((l) => l());
}

export const workspace = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    hydrate();
    return () => listeners.delete(l);
  },
  projectNames: () => Object.keys(projects),
  open(name: string) {
    const files = projects[name];
    if (!files) return false;
    set({ project: name, files: { ...files }, active: "index.html" });
    return true;
  },
  /** Create (or overwrite) a project from a template and open it. */
  create(name: string, template: string = "blank-app") {
    projects[name] = { ...(TEMPLATES[template] ?? BLANK) };
    changedAt[name] = Date.now();
    set({ project: name, files: { ...projects[name]! }, active: "index.html" });
  },
  /** Open a project that came from another device. Never overwrites one here: a clash gets a number. Returns its name. */
  adopt(name: string, files: Files) {
    const same = (f?: Files) => !!f && Object.keys(f).length === Object.keys(files).length && Object.keys(files).every((k) => f[k] === files[k]);
    let as = name;
    for (let n = 2; projects[as] && !same(projects[as]); n++) as = `${name}-${n}`;
    projects[as] = { ...files };
    set({ project: as, files: { ...files }, active: "index.html" in files ? "index.html" : (Object.keys(files)[0] ?? "index.html") });
    return as;
  },
  filesOf: (name: string): { files: Files; at: number } | null => (projects[name] ? { files: projects[name], at: changedAt[name] ?? 0 } : null),
  /** Open a chat's project. Its saved files are used when they're newer than the ones here (Undo brings those back). */
  bring(name: string, files: Files, at: number) {
    const here = projects[name];
    if (here && (at <= (changedAt[name] ?? 0) || JSON.stringify(here) === JSON.stringify(files))) return void workspace.open(name);
    if (here) (past[name] ??= []).push(here);
    changedAt[name] = at;
    set({ project: name, files: { ...files }, active: "index.html" in files ? "index.html" : (Object.keys(files)[0] ?? "index.html") });
  },
  reset() {
    remember();
    set({ files: { ...(TEMPLATES[state.project] ?? BLANK) } });
  },
  setActive: (active: string) => set({ active }),
  writeFile: (name: string, content: string) => {
    if (state.files[name] === content) return;
    remember(name);
    set({ files: { ...state.files, [name]: content } });
  },
  writeFiles: (patch: Files) => {
    remember();
    set({ files: { ...state.files, ...patch } });
  },
  /**
   * Put a finished picture where its backdrop is, in whichever project ordered it. Undo steps get it too, so stepping
   * back never brings the backdrop back. Nothing happens if the site no longer has it.
   */
  fillIn(project: string, name: string, content: string) {
    const fill = (f: Files): Files => (orderOf(name, f[name]) ? { ...f, [name]: content } : f);
    past[project] = (past[project] ?? []).map(fill);
    future[project] = (future[project] ?? []).map(fill);
    if (project === state.project) set({ files: fill(state.files) });
    else if (projects[project]) {
      projects[project] = fill(projects[project]);
      changedAt[project] = Date.now();
      save();
    }
  },
  /** The last change is kept in this browser (false: it's full). */
  isSaved: () => saved,
  canUndo: () => (past[state.project]?.length ?? 0) > 0,
  canRedo: () => (future[state.project]?.length ?? 0) > 0,
  /** Step back one change (e.g. an AI edit you don't like). */
  undo() {
    const prev = past[state.project]?.pop();
    if (!prev) return false;
    (future[state.project] ??= []).push(state.files);
    lastTyping = { file: "", at: 0 };
    set({ files: prev, active: state.active in prev ? state.active : "index.html" });
    return true;
  },
  redo() {
    const next = future[state.project]?.pop();
    if (!next) return false;
    (past[state.project] ??= []).push(state.files);
    lastTyping = { file: "", at: 0 };
    set({ files: next, active: state.active in next ? state.active : "index.html" });
    return true;
  },
  /** Test helper: restore initial state. */
  _reset() {
    hydrated = true;
    try {
      localStorage.removeItem(WS_KEY);
    } catch {
      /* ignore */
    }
    for (const k of Object.keys(projects)) delete projects[k];
    for (const k of Object.keys(past)) delete past[k];
    for (const k of Object.keys(future)) delete future[k];
    for (const k of Object.keys(changedAt)) delete changedAt[k];
    lastTyping = { file: "", at: 0 };
    Object.assign(projects, TEMPLATES);
    state = {
      project: "blank-app",
      files: { ...TEMPLATES["blank-app"]! },
      active: "index.html",
      rev: 0,
    };
    listeners.forEach((l) => l());
  },
};

export function useWorkspace() {
  return useSyncExternalStore(workspace.subscribe, workspace.get, workspace.get);
}

/**
 * A tiny config script injected into built/exported pages: sets window.OG_PROJECT
 * and, when the Supabase connector is enabled, window.OG_SUPABASE so generated
 * features (e.g. the contact form) can talk to the backend. Publishable key only.
 */
function connectorConfigScript(): string {
  let cfg = `window.OG_PROJECT=${JSON.stringify(state.project)};`;
  try {
    if (connectors.isEnabled("supabase")) {
      const c = connectors.configOf("supabase");
      if (c["url"] && c["anonKey"]) {
        cfg += `window.OG_SUPABASE={url:${JSON.stringify(c["url"])},key:${JSON.stringify(c["anonKey"])}};`;
      }
    }
  } catch {
    /* connectors unavailable — OG_PROJECT only */
  }
  return `<script>${cfg}</script>`;
}

const injectAfterBody = (doc: string, inject: string) =>
  /<body[^>]*>/i.test(doc)
    ? doc.replace(/<body[^>]*>/i, (m) => `${m}${inject}`)
    : `${inject}${doc}`;

/** Inline styles.css and app.js into a single self-contained HTML document. */
export function buildDoc(files: Files) {
  const f = inlineMedia(files);
  const html = f["index.html"] ?? "";
  const css = f["styles.css"] ?? "";
  const js = f["app.js"] ?? "";
  const cfg = connectorConfigScript();
  if (/<html/i.test(html)) {
    // Function replacers so `$` sequences in user code are not treated as patterns.
    const doc = html
      .replace(/<link[^>]*href=["']styles\.css["'][^>]*>/i, () => `<style>${css}</style>`)
      .replace(/<script[^>]*src=["']app\.js["'][^>]*><\/script>/i, () => `<script>${js}</script>`);
    return withPoweredBy(injectAfterBody(doc, cfg));
  }
  return withPoweredBy(
    `<!doctype html><html><head><style>${css}</style></head><body>${cfg}${html}<script>${js}</script></body></html>`,
  );
}

/** Wrap a fragment index.html in a full document that links styles.css / app.js, for multi-file export. */
export function standaloneIndex(f: Files) {
  const html = f["index.html"] ?? "";
  const cfg = connectorConfigScript();
  if (/<html/i.test(html)) return withPoweredBy(injectAfterBody(html, cfg));
  return withPoweredBy(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="styles.css">
</head>
<body>
${cfg}
${html}
<script src="app.js"></script>
</body>
</html>
`);
}
