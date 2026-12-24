import { useCallback, useSyncExternalStore } from "react";
import { chatDb } from "./chat-db";
import { driveLink, peerFetch, MACHINE_LABEL, type MachineId, type Peer } from "./drive-link";

/**
 * Chat history for every tool (the owner, 2026-12-22: "sessions/chats history like chatgpt or claude ... so I can continue
 * previous chats with each tools"). Each tool keeps its work in a LiveChat instead of useState, so it survives leaving the
 * screen, switching chats and reloading. Chats are saved on this device and on the owner's own computers (ChatShelf in
 * og_jobs.py), never anywhere else.
 */

export type ChatTool = "print3d" | "image" | "build" | "musicvideo" | "video" | "music" | "dev" | "chat";
export type ChatHead = {
  id: string;
  tool: ChatTool;
  title: string;
  /** Renamed by hand: the title stays as it is. */
  named: boolean;
  thumb: string;
  /** What it belongs to (a Build chat's project). */
  tag: string;
  created: number;
  updated: number;
  /** The saved work, and the photos and files it uses, by SHA-256. */
  data: string;
  files: string[];
};
/** `synced`: the newest shared version this copy grew from. */
type Local = ChatHead & { synced: number };
export type ChatItem = ChatHead & { here: boolean; on: MachineId[] };
type View = { items: ChatHead[]; removed: string[] };

export type Kept = { f: string; type: string };
type State = Record<string, unknown>;
export type ToolDef = {
  /** Changing one of these saves the chat. */
  keys: readonly string[];
  /** What to save, or null while there's nothing worth keeping. `keep` stores a photo or file. */
  save: (s: State, keep: (b: Blob) => Promise<Kept>) => Promise<{ title: string; thumb?: string; tag?: string; data: unknown } | null>;
  load: (data: never, file: (k: Kept) => Promise<Blob>) => Promise<State>;
  /** It's working on something right now. */
  busy?: (s: State) => boolean;
  /** Work this browser saved before there were chats. */
  legacy?: () => State[];
};

const defs = new Map<ChatTool, ToolDef>();
export const defineTool = (tool: ChatTool, def: ToolDef) => void defs.set(tool, def);

/** A tool whose work is plain data. `old` maps each key to where this browser used to keep it. */
export function plainTool(keys: readonly string[], about: (s: State) => { title: string; thumb?: string } | null, busy: (s: State) => boolean, old: Record<string, string> = {}): ToolDef {
  return {
    keys,
    busy,
    save: async (s) => {
      const a = about(s);
      return a && { ...a, data: Object.fromEntries(keys.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) };
    },
    load: async (d) => d as State,
    legacy: () => {
      const s: State = {};
      for (const [k, at] of Object.entries(old)) {
        try {
          const raw = localStorage.getItem(at);
          if (raw !== null) s[k] = JSON.parse(raw);
        } catch {
          // unreadable: start without it
        }
      }
      return about(s) ? [s] : [];
    },
  };
}

const newId = () => (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `chat-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);
const hashes = new WeakMap<Blob, string>();
async function sha(b: Blob): Promise<string> {
  const known = hashes.get(b);
  if (known) return known;
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", await b.arrayBuffer()));
  const h = [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
  hashes.set(b, h);
  return h;
}

export class LiveChat {
  id = newId();
  /** Stays the same even when a clash gives the chat a new id. */
  readonly key = newId();
  state: State = {};
  /** For the running job: abort controllers and the like. Never saved. */
  mem: Record<string, unknown> = {};
  base = 0;
  created = 0;
  /** Deleted: whatever is still running no longer saves. */
  dropped = false;
  constructor(readonly tool: ChatTool) {}
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private since = 0;
  private work: Promise<void> = Promise.resolve();

  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  };
  peek<T>(k: string, init: T | (() => T)): T {
    if (!(k in this.state)) this.state[k] = typeof init === "function" ? (init as () => T)() : init;
    return this.state[k] as T;
  }
  set(k: string, v: unknown) {
    const next = typeof v === "function" ? (v as (x: unknown) => unknown)(this.state[k]) : v;
    if (Object.is(next, this.state[k])) return;
    const was = this.busy;
    this.state = { ...this.state, [k]: next };
    if (was && !this.busy) queueMicrotask(() => void this.flush()); // finished work is saved at once
    this.listeners.forEach((l) => l());
    if (defs.get(this.tool)?.keys.includes(k)) this.touch();
  }
  get busy() {
    return defs.get(this.tool)?.busy?.(this.state) ?? false;
  }
  get dirty() {
    return this.timer !== null;
  }
  /** Something worth saving changed. Waits for a pause, but never longer than 5 s. */
  touch() {
    if (this.dropped) return;
    const now = Date.now();
    if (this.timer) clearTimeout(this.timer);
    else this.since = now;
    this.timer = setTimeout(() => void this.flush(), Math.max(0, Math.min(800, this.since + 5000 - now)));
  }
  flush(): Promise<void> {
    if (!this.timer) return this.work;
    clearTimeout(this.timer);
    this.timer = null;
    return (this.work = this.work.then(() => save(this)).catch((e: Error) => {
      problem = full(e) ? "This browser's storage is full, so the newest changes aren't saved." : "This browser couldn't save the newest changes.";
      changed();
    }));
  }
}

const full = (e: Error) => e.name === "QuotaExceededError";
let problem = "";
const lives: LiveChat[] = [];
const now = new Map<ChatTool, LiveChat>();
let local = new Map<string, Local>();
let gone = new Set<string>();
let views = new Map<MachineId, View>();
/** What the computers had last time, for when they're off. */
let seen: ChatItem[] = [];
let list: ChatItem[] = [];
const NONE: ChatItem[] = [];
const listeners = new Set<() => void>();

/** One list from this device and every computer: the newest version of each chat, without deleted ones. Pure + tested. */
export function mergeChats(mine: ChatHead[], from: [MachineId, View][], removed: Set<string>, last: ChatItem[] = []): ChatItem[] {
  const out = new Map<string, ChatItem>();
  const dead = new Set([...removed, ...from.flatMap(([, v]) => v.removed)]);
  const put = (h: ChatHead, on: MachineId | null) => {
    if (dead.has(h.id)) return;
    const b = out.get(h.id);
    if (!b || h.updated > b.updated) out.set(h.id, { ...h, thumb: h.thumb || b?.thumb || "", here: !on, on: on ? [on] : [] });
    else if (h.updated === b.updated) out.set(h.id, { ...b, here: b.here || !on, on: on && !b.on.includes(on) ? [...b.on, on] : b.on });
  };
  for (const h of mine) put(h, null);
  for (const [id, v] of from) for (const h of v.items) put(h, id);
  const up = new Set(from.map(([id]) => id));
  for (const h of last) for (const id of h.on) if (!up.has(id)) put(h, id);
  return [...out.values()].sort((a, b) => b.updated - a.updated);
}

function changed() {
  list = mergeChats([...local.values()], [...views], gone, seen);
  listeners.forEach((l) => l());
}

let ready: Promise<void> | null = null;
/** What this device remembers. */
const start = () =>
  (ready ??= (async () => {
    try {
      local = new Map((await chatDb.all<Local>("heads")).map((h) => [h.id, h]));
      gone = new Set((await chatDb.get<string[]>("meta", "gone")) ?? []);
      seen = (await chatDb.get<ChatItem[]>("meta", "seen")) ?? [];
      void navigator.storage?.persist?.().catch(() => false);
    } catch {
      // storage is blocked: chats last as long as this page, and on the computers
    }
    changed();
  })());

async function save(c: LiveChat): Promise<void> {
  await start();
  if (!defs.has(c.tool)) await screens[c.tool]?.().catch(() => {});
  const def = defs.get(c.tool);
  const keptFiles = new Map<string, Blob>();
  const keep = async (b: Blob): Promise<Kept> => {
    const f = await sha(b);
    keptFiles.set(f, b);
    return { f, type: b.type };
  };
  const snap = await def?.save(c.state, keep);
  if (!snap) return;
  const body = new Blob([JSON.stringify(snap.data)], { type: "application/json" });
  const data = await sha(body);
  let was = await chatDb.get<Local>("heads", c.id);
  if (gone.has(c.id) || (was && was.updated > c.base)) {
    // Deleted, or changed in another tab: this work carries on as its own chat.
    c.id = newId();
    c.created = 0;
    was = undefined;
  }
  const title = (was?.named ? was.title : snap.title.trim().replace(/\s+/g, " ").slice(0, 120)) || "New chat";
  const thumb = snap.thumb ?? "";
  if (was && was.data === data && was.title === title && was.thumb === thumb) return;
  c.created ||= was?.created ?? Date.now();
  const head: Local = {
    id: c.id, tool: c.tool, title, named: was?.named ?? false, thumb, tag: snap.tag ?? "", created: c.created,
    updated: Math.max(Date.now(), c.base + 1), data, files: [...keptFiles.keys()], synced: was?.synced ?? 0,
  };
  const have = new Set(await chatDb.keys("files"));
  for (const [f, b] of [...keptFiles, [data, body] as const]) if (!have.has(f)) await store(f, b);
  await chatDb.put("heads", c.id, head);
  c.base = head.updated;
  local.set(c.id, head);
  problem = "";
  if (now.get(c.tool) === c) remember(c.tool, c.id);
  changed();
  if (was) void sweep([was.data, ...was.files]);
  share(1500);
}

/** Keep a file here; when the browser is full, let go of the oldest chats the computers already have. */
async function store(f: string, b: Blob): Promise<void> {
  for (;;) {
    try {
      return await chatDb.put("files", f, b);
    } catch (e) {
      const open = new Set(lives.map((c) => c.id));
      const old = list.filter((x) => x.here && x.on.length && !open.has(x.id)).pop();
      if (!full(e as Error) || !old) throw e;
      const h = local.get(old.id)!;
      await chatDb.del("heads", old.id);
      local.delete(old.id);
      changed();
      await sweep([h.data, ...h.files]);
    }
  }
}

/** Drop files no chat on this device uses any more. */
async function sweep(files: string[]) {
  const used = new Set([...local.values()].flatMap((h) => [h.data, ...h.files]));
  for (const f of new Set(files)) if (!used.has(f)) await chatDb.del("files", f).catch(() => {});
}

const peers = (): Peer[] => driveLink.get().peers ?? [];
async function call<T>(p: Peer, body?: unknown): Promise<{ status: number; b: T | null }> {
  try {
    const r = await peerFetch(p, "/og/chats", {
      signal: AbortSignal.timeout(15_000),
      ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, b: (await r.json().catch(() => null)) as T | null };
  } catch {
    return { status: 0, b: null }; // off, asleep, or an older kit
  }
}

let sharing: Promise<void> | null = null;
let again = false;
let shareTimer: ReturnType<typeof setTimeout> | null = null;
function share(wait: number) {
  if (shareTimer) clearTimeout(shareTimer);
  shareTimer = setTimeout(() => ((shareTimer = null), void syncChats()), wait);
}

/** Bring this device and every computer that answers up to date with each other. */
export function syncChats(): Promise<void> {
  if (sharing) {
    again = true;
    return sharing;
  }
  return (sharing = (async () => {
    await start();
    do {
      again = false;
      await Promise.all(peers().map((p) => syncWith(p).catch(() => {})));
    } while (again);
    for (const id of [...views.keys()]) if (!peers().some((p) => p.id === id)) views.delete(id);
    changed();
    seen = list.filter((x) => x.on.length);
    await chatDb.put("meta", "seen", seen).catch(() => {});
  })().finally(() => (sharing = null)));
}

async function syncWith(p: Peer): Promise<void> {
  const { b: v } = await call<View>(p);
  if (!Array.isArray(v?.items) || !Array.isArray(v?.removed)) return void views.delete(p.id);
  views.set(p.id, v);
  changed();
  // Deleted there: deleted here, unless this device has work nobody else has seen.
  for (const id of v.removed) {
    const h = local.get(id);
    if (h && h.updated > h.synced) await fork(h);
    else if (h) await forget(id);
  }
  const there = new Map(v.items.map((h) => [h.id, h]));
  const dead = v.items.filter((h) => gone.has(h.id)).map((h) => h.id);
  if (dead.length && (await call(p, { remove: dead })).status === 200) v.items = v.items.filter((h) => !gone.has(h.id));
  for (const h of [...local.values()]) {
    const t = there.get(h.id);
    if (!t || t.updated < h.updated || h.updated > h.synced) {
      if (t && t.updated !== h.updated && t.updated > h.synced && h.updated > h.synced) await fork(h);
      else if (!t || t.updated !== h.updated) {
        if (await push(p, h)) v.items = [h, ...v.items.filter((x) => x.id !== h.id)];
      } else await mark(h);
    }
  }
}

/** Note that a computer has this version. */
async function mark(h: Local) {
  const at = local.get(h.id);
  if (!at || at.synced >= h.updated) return;
  const next = { ...at, synced: h.updated };
  local.set(h.id, next);
  await chatDb.put("heads", h.id, next);
}

async function push(p: Peer, h: Local): Promise<boolean> {
  const { synced, ...chat } = h;
  for (let round = 0; round < 3; round++) {
    const { status, b } = await call<{ ok?: boolean; missing?: string[] }>(p, { chat, was: synced });
    if (status === 409 && h.updated > synced) await fork(h);
    if (status !== 200 || !b) return false;
    if (b.ok) return mark(h).then(() => true);
    for (const f of b.missing ?? []) {
      const blob = await chatDb.get<Blob>("files", f);
      if (!blob) return false;
      const r = await peerFetch(p, `/og/chats/${h.id}/${f}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: blob, signal: AbortSignal.timeout(300_000) });
      if (!r.ok) return false;
    }
  }
  return false;
}

/** Two devices changed the same chat: this device's version becomes its own chat, so neither is lost. */
async function fork(h: Local) {
  if (local.get(h.id)?.updated !== h.updated) return; // both computers said so: once is enough
  const id = newId();
  const copy: Local = { ...h, id, title: `${h.title.slice(0, 100)} (from this device)`, named: true, synced: 0 };
  local.set(id, copy);
  local.delete(h.id);
  for (const c of lives) if (c.id === h.id) (c.id = id), now.get(c.tool) === c && remember(c.tool, id);
  await chatDb.put("heads", id, copy);
  await chatDb.del("heads", h.id);
  again = true;
  changed();
}

async function forget(id: string) {
  const h = local.get(id);
  local.delete(id);
  await chatDb.del("heads", id).catch(() => {});
  if (h) await sweep([h.data, ...h.files]);
}

const NOW = "og-chat-now:";
function remember(tool: ChatTool, id: string | null) {
  try {
    if (id) localStorage.setItem(NOW + tool, id);
    else localStorage.removeItem(NOW + tool);
  } catch {
    // storage is off: the tool opens on a new chat next time
  }
}

/** Let go of older chats' photos and models; ones still working or not saved yet stay. */
function trim(tool: ChatTool) {
  const idle = lives.filter((c) => c.tool === tool && c !== now.get(tool) && !c.busy && !c.dirty && c.base > 0);
  for (const c of idle.slice(0, -3)) lives.splice(lives.indexOf(c), 1);
}

function show(c: LiveChat): LiveChat {
  const before = now.get(c.tool);
  if (before && before !== c) void before.flush();
  if (!lives.includes(c)) lives.push(c);
  now.set(c.tool, c);
  remember(c.tool, c.base ? c.id : null);
  trim(c.tool);
  listeners.forEach((l) => l());
  return c;
}

export function newChat(tool: ChatTool, state: State = {}): LiveChat {
  const c = new LiveChat(tool);
  c.state = { ...state };
  if (Object.keys(state).length) c.touch();
  return show(c);
}

const asked = new Set<ChatTool>();
/** Once per browser: work kept here before there were chats becomes chats. */
function bringOld(tool: ChatTool) {
  if (asked.has(tool) || !defs.has(tool)) return;
  asked.add(tool);
  try {
    if (localStorage.getItem(`og-chats-from:${tool}`)) return;
    localStorage.setItem(`og-chats-from:${tool}`, "1");
    const free = !now.has(tool) && !localStorage.getItem(NOW + tool);
    for (const s of defs.get(tool)?.legacy?.() ?? []) {
      const old = new LiveChat(tool);
      old.state = s;
      old.touch();
      lives.push(old);
      if (free) now.set(tool, old);
    }
  } catch {
    // storage is off
  }
}

/** The chat a tool has open. The first time, that's the one it had open last. */
export function currentChat(tool: ChatTool): LiveChat {
  bringOld(tool);
  const c = now.get(tool);
  if (c) return c;
  let id: string | null = null;
  try {
    id = localStorage.getItem(NOW + tool);
  } catch {
    // storage is off
  }
  const first = new LiveChat(tool);
  if (id) {
    first.id = id;
    first.mem["opening"] = true;
    queueMicrotask(() => void start().then(() => fill(first, local.get(id)!)).catch(() => Object.assign(first, { id: newId(), base: 0, state: {} })).finally(() => {
      first.mem["opening"] = false;
      if (now.get(tool) === first) now.set(tool, first);
      listeners.forEach((l) => l());
    }));
  }
  lives.push(first);
  now.set(tool, first);
  return first;
}
export const isOpening = (c: LiveChat) => c.mem["opening"] === true;

async function fill(c: LiveChat, h: Local) {
  const read = async (k: Kept) => {
    const b = await chatDb.get<Blob>("files", k.f);
    if (!b) throw new Error("Part of this chat is missing on this device.");
    const typed = b.type === k.type ? b : new Blob([b], { type: k.type });
    hashes.set(typed, k.f);
    return typed;
  };
  const data = JSON.parse(await (await read({ f: h.data, type: "application/json" })).text()) as never;
  c.state = await defs.get(h.tool)!.load(data, read);
  c.id = h.id;
  c.base = h.updated;
  c.created = h.created;
}

/** Get the newest version of a chat onto this device. */
async function fetchChat(id: string): Promise<Local> {
  const it = list.find((x) => x.id === id);
  const mine = local.get(id);
  if (!it) throw new Error("That chat was deleted.");
  if (mine && mine.updated >= it.updated) return mine;
  const from = peers().find((p) => it.on.includes(p.id));
  if (!from) {
    if (mine) return mine;
    throw new Error(`Turn on the ${it.on.map((m) => MACHINE_LABEL[m]).join(" or the ")} to open this chat.`);
  }
  const have = new Set(await chatDb.keys("files"));
  for (const f of [it.data, ...it.files]) {
    if (have.has(f)) continue;
    const r = await peerFetch(from, `/og/chats/${id}/${f}`, { signal: AbortSignal.timeout(300_000) }).catch(() => null);
    if (!r?.ok) throw new Error("The chat didn't load. Check the connection and try again.");
    const b = await r.blob();
    if ((await sha(b)) !== f) throw new Error("Part of the chat arrived damaged. Try again.");
    await store(f, b);
  }
  const { here: _h, on: _o, ...head } = it;
  const h: Local = { ...head, synced: it.updated };
  await chatDb.put("heads", id, h);
  local.set(id, h);
  changed();
  return h;
}

export async function openChat(id: string): Promise<LiveChat> {
  await start();
  const it = list.find((x) => x.id === id);
  const live = lives.find((c) => c.id === id && !isOpening(c));
  if (live && (live.busy || live.dirty || !it || it.updated <= live.base)) return live.set("opens", Number(live.state["opens"] ?? 0) + 1), show(live);
  const h = await fetchChat(id);
  const c = new LiveChat(h.tool);
  await screens[h.tool]?.(); // the tool's own code knows how to read its chats
  await fill(c, h);
  if (live) lives.splice(lives.indexOf(live), 1);
  c.state["opens"] = 1;
  return show(c);
}
/** Each tool's screen, loaded before one of its chats is read (set by the chat sidebar). */
export const screens: Partial<Record<ChatTool, () => Promise<unknown>>> = {};

/** The newest chat with this tag that's in use or saved. */
export function findChat(tool: ChatTool, tag: string, tagOf: (s: State) => unknown): LiveChat | string | null {
  const live = [...lives].reverse().find((c) => c.tool === tool && tagOf(c.state) === tag && !isOpening(c));
  return live ?? list.find((x) => x.tool === tool && x.tag === tag && (x.here || peers().some((p) => x.on.includes(p.id))))?.id ?? null;
}
export const showChat = show;

export async function renameChat(id: string, title: string): Promise<void> {
  const name = title.trim().replace(/\s+/g, " ").slice(0, 120);
  if (!name) return;
  const live = lives.find((c) => c.id === id);
  await live?.flush();
  const h = await fetchChat(id);
  const next: Local = { ...h, title: name, named: true, updated: Math.max(Date.now(), h.updated + 1) };
  await chatDb.put("heads", id, next);
  local.set(id, next);
  if (live) live.base = next.updated;
  changed();
  share(0);
}

/** Delete a chat here and on both computers (one that's off, as soon as it's back). Finished pictures and models stay. */
export async function deleteChat(id: string): Promise<void> {
  await start();
  gone.add(id);
  await chatDb.put("meta", "gone", [...gone].slice(-2000)).catch(() => {});
  for (const c of lives.filter((x) => x.id === id)) {
    c.dropped = true;
    lives.splice(lives.indexOf(c), 1);
    if (now.get(c.tool) === c) (now.delete(c.tool), remember(c.tool, null), show(new LiveChat(c.tool)));
  }
  await forget(id);
  changed();
  await syncChats();
}

function subscribe(l: () => void) {
  listeners.add(l);
  void start();
  return () => void listeners.delete(l);
}
export const useChats = () => useSyncExternalStore(subscribe, () => list, () => NONE);
export const useChatProblem = () => useSyncExternalStore(subscribe, () => problem, () => "");
export const useCurrentChat = (tool: ChatTool) => useSyncExternalStore(subscribe, () => currentChat(tool), () => null);
export const useIsOpening = (c: LiveChat | null) => useSyncExternalStore(subscribe, () => !c || isOpening(c), () => true);
/** The chat each tool has open, without opening any. */
export const openIds = () => [...now.values()].map((c) => c.id);

/** useState that belongs to a chat: it outlives the screen, and its setter keeps writing to that chat. */
export function useChatState<T>(chat: LiveChat, key: string, init: T | (() => T)) {
  const read = () => chat.peek(key, init);
  const value = useSyncExternalStore(chat.subscribe, read, read);
  const set = useCallback((v: T | ((old: T) => T)) => chat.set(key, v), [chat, key]);
  return [value, set] as const;
}
/** useRef that belongs to a chat (the running job's controller). Never saved. */
export function chatRef<T>(chat: LiveChat, key: string, init: T): { current: T } {
  return (chat.mem[key] ??= { current: init }) as { current: T };
}

/** Shrink data before it's kept (painted models). */
export async function squash(b: Blob): Promise<Blob> {
  return new Response(b.stream().pipeThrough(new CompressionStream("gzip"))).blob();
}
export async function unsquash(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await new Response(b.stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

if (typeof window !== "undefined") {
  const flushAll = () => lives.forEach((c) => void c.flush());
  window.addEventListener("pagehide", flushAll);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) flushAll();
    else if (ready) share(500);
  });
  let up = "";
  driveLink.subscribe(() => {
    const key = peers().map((p) => p.id).sort().join();
    if (key !== up) ((up = key), key ? share(1000) : changed());
  });
}

/** Test helper. */
export function _resetChats() {
  lives.splice(0).forEach((c) => (c.dropped = true));
  now.clear();
  asked.clear();
  local = new Map();
  gone = new Set();
  views = new Map();
  seen = [];
  list = [];
  ready = null;
  chatDb._wipe();
  listeners.forEach((l) => l());
}
