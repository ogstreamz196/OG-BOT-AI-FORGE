import { useSyncExternalStore } from "react";
import { autoCapNow, MAX_PARAMS_B, overAutoCap, pickModel, smallMachine, swapModel } from "./orchestrator";

/**
 * Local AI model catalog + status. The studio ships with no weights — the user
 * downloads models later into a local inference engine (Ollama / llama.cpp /
 * ComfyUI). This store tracks which models the user has marked installed and
 * which is the active one, so the chat can target it. Persisted to localStorage.
 */

export type ModelRole = "coder" | "reasoning" | "chat" | "json" | "vision" | "embed" | "image" | "music";

export type ModelDef = {
  id: string;
  name: string;
  role: ModelRole;
  /** Approx download size, GB. */
  size: number;
  /** Approx VRAM to run, GB. */
  vram: number;
  /** Ollama/registry pull tag, for when a local engine is connected. */
  pull: string;
};

export const MODEL_CATALOG: ModelDef[] = [
  { id: "gpt-oss-20b", name: "gpt-oss 20B · lead coder in beast mode (downloads by itself when docked)", role: "coder", size: 13, vram: 14, pull: "gpt-oss:20b" },
  { id: "qwen2.5-coder-14b", name: "Qwen 2.5 Coder 14B · lead coder (docked)", role: "coder", size: 9, vram: 10.5, pull: "qwen2.5-coder:14b" },
  { id: "qwen2.5-coder-7b", name: "Qwen 2.5 Coder 7B · handheld / low power", role: "coder", size: 4.7, vram: 6, pull: "qwen2.5-coder:7b" },
  { id: "qwen2.5-14b", name: "Qwen 2.5 14B · cinematic director & lyrics", role: "chat", size: 9, vram: 10.5, pull: "qwen2.5:14b" },
  { id: "qwen2.5-7b", name: "Qwen 2.5 7B · director (low power)", role: "chat", size: 4.7, vram: 6, pull: "qwen2.5:7b" },
  { id: "deepseek-r1-14b", name: "DeepSeek R1 14B · extended reasoning", role: "reasoning", size: 9, vram: 10.5, pull: "deepseek-r1:14b" },
  { id: "deepseek-r1-8b", name: "DeepSeek R1 8B · reasoning (low power)", role: "reasoning", size: 4.9, vram: 6.5, pull: "deepseek-r1:8b" },
  { id: "phi4-14b", name: "Phi-4 14B · math & algorithms", role: "reasoning", size: 9.1, vram: 10.5, pull: "phi4:14b" },
  { id: "dolphin3-8b", name: "Dolphin 3 8B · zero-refusal lyrics", role: "chat", size: 4.9, vram: 6.5, pull: "dolphin3:8b" },
  { id: "gemma4-12b", name: "Gemma 4 12B · high-IQ generalist (Ultra)", role: "chat", size: 8, vram: 9.5, pull: "gemma4:12b" },
  { id: "mistral-nemo-12b", name: "Mistral Nemo 12B · strict JSON", role: "json", size: 7.1, vram: 9, pull: "mistral-nemo:12b" },
  { id: "hermes3-8b", name: "Hermes 3 8B · strict JSON (low power)", role: "json", size: 4.7, vram: 6, pull: "hermes3:8b" },
  { id: "llama3.2-vision-11b", name: "Llama 3.2 Vision 11B · visual consistency", role: "vision", size: 7.8, vram: 9.5, pull: "llama3.2-vision:11b" },
  { id: "qwen2.5-coder-3b", name: "Qwen 2.5 Coder 3B · smooth coder (Intel PC)", role: "coder", size: 1.9, vram: 3, pull: "qwen2.5-coder:3b" },
  { id: "qwen3-4b", name: "Qwen 3 4B · smooth chat & thinking (Intel PC)", role: "chat", size: 2.6, vram: 4, pull: "qwen3:4b" },
  { id: "phi4-mini", name: "Phi-4 Mini 3.8B · smooth reasoning (Intel PC)", role: "reasoning", size: 2.5, vram: 4, pull: "phi4-mini" },
  { id: "gemma3-4b", name: "Gemma 3 4B · smooth writing (Intel PC)", role: "chat", size: 3.3, vram: 4.5, pull: "gemma3:4b" },
  { id: "qwen2.5-3b", name: "Qwen 2.5 3B · smooth JSON & chat (Intel PC)", role: "json", size: 1.9, vram: 3, pull: "qwen2.5:3b" },
  { id: "qwen2.5-1.5b", name: "Qwen 2.5 1.5B · OG SIGNAL ENGINE's model (shared)", role: "chat", size: 1, vram: 2, pull: "qwen2.5:1.5b" },
  { id: "llama3.2-3b", name: "Llama 3.2 3B · instant testing", role: "chat", size: 2, vram: 3.5, pull: "llama3.2:3b" },
  { id: "nomic-embed-text", name: "Nomic Embed Text · offline semantic search", role: "embed", size: 0.3, vram: 1, pull: "nomic-embed-text:latest" },
  { id: "sdxl-turbo", name: "SDXL Turbo (image, ComfyUI)", role: "image", size: 7, vram: 8, pull: "sdxl-turbo" },
  { id: "musicgen-small", name: "MusicGen Small (audio)", role: "music", size: 2, vram: 4, pull: "musicgen-small" },
];

export const ROLE_LABEL: Record<ModelRole, string> = {
  coder: "Coding",
  reasoning: "Reasoning",
  chat: "Writing & chat",
  json: "Strict JSON",
  vision: "Vision",
  embed: "Embeddings",
  image: "Image",
  music: "Music",
};

export type ModelStatus = "available" | "installed";

type State = {
  /** id -> status. Absent means "available" (not installed). */
  installed: Record<string, ModelStatus>;
  /** active model driving the chat: a catalog id OR a raw Ollama tag, or null. */
  active: string | null;
  /** The size limit of the PC it was picked on: a big model picked for the RTX 5080 isn't forced on the Intel. */
  cap?: number;
  /** Raw model tags actually installed on the connected Ollama server (live truth). */
  live: string[];
  /** New lead models already switched to once (PROMOTE), so a later choice by hand is never overridden. */
  promoted?: string[];
};

/**
 * A new lead coder takes over once, the first time it's installed, but only from the old default (or nothing
 * chosen): a model picked by hand stays picked (kit 1.9.24: gpt-oss:20b after qwen2.5-coder:14b).
 */
export const PROMOTE: { to: string; from: string[] }[] = [
  { to: "gpt-oss:20b", from: ["qwen2.5-coder:14b", "qwen2.5-coder-14b"] },
];
/** Which model to switch to now, if any, and the new promoted list. Pure + tested. */
export function promotion(
  live: string[],
  active: string | null,
  promoted: string[] = [],
): { active: string; promoted: string[] } | null {
  const norm = (t: string) => (t.includes(":") ? t : `${t}:latest`);
  for (const p of PROMOTE) {
    if (promoted.includes(p.to)) continue;
    const tag = live.find((t) => norm(t) === norm(p.to));
    if (!tag) continue;
    if (active !== null && !p.from.includes(active)) continue;
    return { active: tag, promoted: [...promoted, p.to] };
  }
  return null;
}

const STORAGE_KEY = "og-models-v1";

function load(): State {
  const base: State = { installed: {}, active: null, live: [] };
  if (typeof localStorage === "undefined") return base;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    // `live` is runtime truth from the engine; never restore a stale list.
    return raw ? { ...base, ...(JSON.parse(raw) as Partial<State>), live: [] } : base;
  } catch {
    return base;
  }
}

let state: State = load();
const SERVER_SNAPSHOT: State = { installed: {}, active: null, live: [] };
const listeners = new Set<() => void>();
let hydrated = false;

function persist() {
  try {
    // Don't persist `live` — it is re-synced from the engine on connect.
    const { installed, active, cap, promoted } = state;
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ installed, active, cap, promoted }));
  } catch {
    /* ignore */
  }
}
function notify() {
  listeners.forEach((l) => l());
}
function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  persist();
  notify();
}

export const models = {
  get: () => state,
  subscribe(l: () => void) {
    if (!hydrated && typeof window !== "undefined") {
      hydrated = true;
      const next = load();
      if (JSON.stringify(next) !== JSON.stringify(state)) {
        state = next;
        notify();
      }
    }
    listeners.add(l);
    return () => listeners.delete(l);
  },
  statusOf: (id: string): ModelStatus => state.installed[id] ?? "available",
  install(id: string) {
    const def = MODEL_CATALOG.find((m) => m.id === id);
    set({
      installed: { ...state.installed, [id]: "installed" },
      // Auto-activate the first installed coder/reasoning model.
      active:
        state.active ??
        (def && (def.role === "coder" || def.role === "reasoning") ? id : state.active),
    });
  },
  uninstall(id: string) {
    const next = { ...state.installed };
    delete next[id];
    set({ installed: next, active: state.active === id ? null : state.active });
  },
  setActive: (id: string | null) => set({ active: id, cap: autoCapNow() }),
  activeDef: (): ModelDef | null => MODEL_CATALOG.find((m) => m.id === state.active) ?? null,
  installedCount: () => Object.values(state.installed).filter((s) => s === "installed").length,

  /** Live Ollama tags currently installed on the connected engine. */
  live: () => state.live,
  liveCount: () => state.live.length,
  /**
   * Record the real model list from the engine (/api/tags). If no model is chosen, auto-pick the best
   * coding model. A choice stays when this PC hasn't got it (it's back after docking); `activeTag` uses the
   * closest one meanwhile. On the small Intel nothing is stored, so its small coder never becomes the choice
   * for beast mode. Idempotent/no-op if unchanged.
   */
  syncLive(names: string[]) {
    const sameList = names.length === state.live.length && names.every((n, i) => state.live[i] === n);
    let active = state.active ?? (smallMachine() ? null : pickModel("code", names));
    let promoted = state.promoted;
    const promo = promotion(names, state.active, state.promoted);
    if (promo) ({ active, promoted } = promo);
    if (sameList && active === state.active) return;
    set({ live: names, active, ...(promoted ? { promoted } : {}) });
  },
  /**
   * The raw tag to send to the engine for the active model: the live tag if the
   * active id is one and this PC runs it smoothly, else the closest one it has.
   */
  activeTag(): string | null {
    const a = state.active;
    const want = MODEL_CATALOG.find((m) => m.id === a)?.pull ?? a;
    if (want && !state.live.length) return want;
    if (want) {
      const near = swapModel(want, state.live);
      const forced = near === want && overAutoCap(want) && (state.cap ?? MAX_PARAMS_B) > autoCapNow();
      const other = forced ? swapModel(want, state.live.filter((t) => t !== want)) : near;
      if (other ?? near) return other ?? near;
    }
    // Nothing chosen: the coder (qwen2.5-coder:14b first) rather than whatever is listed first.
    return pickModel("code", state.live) ?? state.live[0] ?? null;
  },
  _reset() {
    state = { installed: {}, active: null, live: [] };
    persist();
    notify();
  },
};

export function useModels() {
  return useSyncExternalStore(models.subscribe, models.get, () => SERVER_SNAPSHOT);
}
