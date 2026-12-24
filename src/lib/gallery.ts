import { useEffect, useState, useSyncExternalStore } from "react";
import type { GenOpts } from "./image-gen";
import { connectors } from "./connectors";
import { driveLink } from "./drive-link";

/**
 * Persistent Creations gallery. Generated images (and later video exports) are
 * saved here so they survive navigating between tools and reopening the app.
 * Stored in localStorage, capped so it never grows unbounded. URLs reference the
 * local engine (ComfyUI /view); they resolve while that engine is running.
 */

export type Creation = {
  id: string;
  kind: "image" | "video" | "song";
  prompt: string;
  url: string;
  seed: number;
  createdAt: number;
  /** Generation options, so "vary" / "reuse seed" work after a reload. */
  opts?: GenOpts;
  /** ComfyUI file reference, so the image loads from any device (local or remote). */
  img?: { filename: string; subfolder: string; type: string };
};

/** Where to load a creation from right now (follows the drive: local or through the tunnel). */
export function creationUrl(c: Creation): string {
  if (!c.img) return c.url;
  const base = (connectors.configOf("comfyui")["baseUrl"] || "http://127.0.0.1:8188").replace(/\/+$/, "");
  const p = new URLSearchParams({ filename: c.img.filename, subfolder: c.img.subfolder, type: c.img.type });
  return `${base}/view?${p}`;
}

/**
 * True when the picture must be fetched signed in: over the internet the drive's tunnel
 * refuses requests without the D.EV token, and a plain <img src> can't send one (the phone's
 * gallery showed only broken images). Pure + tested.
 */
export function needsSignedLoad(url: string, l: { mode: string; base?: string | null }): boolean {
  return l.mode === "remote" && !!l.base && url.startsWith(l.base);
}

const blobCache = new Map<string, string>();
const BLOB_MAX = 80;

/**
 * The src to show a creation with. Remote: loads it through the signed-in fetch and shows it
 * from memory. Local: the engine URL as it is. `failed` is true when the picture can't be loaded.
 */
export function useCreationSrc(c: Creation): { src: string | null; failed: boolean } {
  const url = creationUrl(c);
  const signed = needsSignedLoad(url, driveLink.get());
  const [state, setState] = useState<{ url: string; src: string | null; failed: boolean }>(() => ({
    url,
    src: signed ? (blobCache.get(url) ?? null) : url,
    failed: false,
  }));
  useEffect(() => {
    if (!signed) {
      setState({ url, src: url, failed: false });
      return;
    }
    const hit = blobCache.get(url);
    if (hit) {
      setState({ url, src: hit, failed: false });
      return;
    }
    let live = true;
    setState({ url, src: null, failed: false });
    // window.fetch adds the sign-in for the drive's address (installDriveFetch).
    void fetch(url)
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        const obj = URL.createObjectURL(await r.blob());
        blobCache.set(url, obj);
        if (blobCache.size > BLOB_MAX) {
          const first = blobCache.keys().next().value;
          if (first !== undefined) {
            URL.revokeObjectURL(blobCache.get(first)!);
            blobCache.delete(first);
          }
        }
        if (live) setState({ url, src: obj, failed: false });
      })
      .catch(() => {
        if (live) setState({ url, src: null, failed: true });
      });
    return () => {
      live = false;
    };
  }, [url, signed]);
  return state.url === url ? { src: state.src, failed: state.failed } : { src: signed ? null : url, failed: false };
}

const driveBase = () => {
  const l = driveLink.get();
  return (l.mode === "local" || l.mode === "remote") && l.base ? l.base : null;
};
/** Mirror a change to the drive's shared gallery (best effort; the local copy always works). */
function toDrive(body: Record<string, unknown>) {
  const base = driveBase();
  if (!base) return;
  void fetch(`${base}/og/gallery`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {});
}

const STORAGE_KEY = "og-gallery-v1";
const MAX = 60;

function load(): Creation[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as Creation[]) : [];
  } catch {
    return [];
  }
}

let state: Creation[] = [];
const SERVER_SNAPSHOT: Creation[] = [];
const listeners = new Set<() => void>();
let hydrated = false;

function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* ignore quota / unavailable */
  }
}
function notify() {
  listeners.forEach((l) => l());
}
function set(next: Creation[]) {
  state = next.slice(0, MAX);
  persist();
  notify();
}

export const gallery = {
  get: () => state,
  subscribe(l: () => void) {
    if (!hydrated && typeof window !== "undefined") {
      hydrated = true;
      const next = load();
      if (next.length) {
        state = next.slice(0, MAX);
        notify();
      }
    }
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** Prepend one or more creations (newest first). */
  add(items: Omit<Creation, "id" | "createdAt">[]): Creation[] {
    const now = Date.now();
    const made: Creation[] = items.map((it, i) => ({
      ...it,
      id: `${now}-${i}-${Math.random().toString(36).slice(2, 8)}`,
      createdAt: now,
    }));
    set([...made, ...state]);
    toDrive({ add: made });
    return made;
  },
  remove(id: string) {
    set(state.filter((c) => c.id !== id));
    toDrive({ remove: [id] });
  },
  clear() {
    set([]);
    toDrive({ clear: true });
  },
  /** Pull the drive's gallery (made on any device) and merge it in, newest first. */
  async syncFromDrive(): Promise<number> {
    const base = driveBase();
    if (!base) return 0;
    try {
      const r = await fetch(`${base}/og/gallery`);
      if (!r.ok) return 0;
      const items = ((await r.json()) as { items?: Creation[] }).items ?? [];
      const known = new Set(state.map((c) => c.id));
      const fresh = items.filter((c) => c && c.id && !known.has(c.id));
      if (fresh.length) set([...fresh, ...state].sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)));
      // Send up anything only this device has.
      const onDrive = new Set(items.map((c) => c.id));
      const mine = state.filter((c) => !onDrive.has(c.id));
      if (mine.length) toDrive({ add: mine });
      return fresh.length;
    } catch {
      return 0;
    }
  },
  count: () => state.length,
};

export function useGallery() {
  return useSyncExternalStore(gallery.subscribe, gallery.get, () => SERVER_SNAPSHOT);
}
