import { newJobId } from "@/lib/jobs";
import { chatRef, defineTool, plainTool, useChatState, type LiveChat } from "@/lib/chats";
import { ChatFrame } from "./ChatFrame";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Clapperboard,
  Copy,
  Download,
  Film,
  Loader2,
  Music2,
  Play,
  RefreshCw,
  Send,
  Square,
  Terminal,
  Wand2,
  Check,
  ChevronRight,
  LayoutGrid,
} from "lucide-react";
import { Panel, Btn, inputCls } from "./ui";
import { cn } from "@/lib/utils";
import { connectors, useConnectors } from "@/lib/connectors";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { useDriveLink } from "@/lib/drive-link";
import { report } from "@/lib/error-log";
import { pingComfy, queueComfy } from "@/lib/music-video";
import {
  DEFAULT_SUNO_BODY,
  DIRECTOR_ENGINES,
  LYRIC_ENGINES,
  OLLAMA_URL,
  TIER_DEFAULTS,
  comfyFinished,
  sunoAudioUrls,
  sunoTaskId,
  comfyBatch,
  fillSunoBody,
  lyricsSystemPrompt,
  lyricsUserPrompt,
  listOllama,
  parseLyrics,
  parseStoryboard,
  pickInstalled,
  sameTag,
  sceneCount,
  stitchBatch,
  storyboardPrompt,
  streamOllama,
  type LyricStyle,
  type Tier,
  type StoryScene,
  type VideoEngine,
} from "@/lib/mv-pipeline";

function download(name: string, content: string, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const copy = (t: string) => void navigator.clipboard?.writeText(t).catch(() => {});

type Health = { state: "checking" | "online" | "offline"; detail: string };

function Dot({ label, h, onRetry }: { label: string; h: Health; onRetry?: () => void }) {
  const color = h.state === "online" ? "#22c55e" : h.state === "checking" ? "#eab308" : "#ef4444";
  return (
    <span className="flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 font-mono text-[11px]">
      <span
        className={cn("h-2 w-2 rounded-full", h.state === "checking" && "animate-pulse")}
        style={{ background: color, boxShadow: `0 0 8px ${color}` }}
      />
      {label} <span className="text-muted-foreground">{h.detail}</span>
      {h.state === "offline" && onRetry && (
        <button onClick={onRetry} className="ml-1 text-primary hover:underline" title="Reconnect">
          <RefreshCw className="inline h-3 w-3" /> reconnect
        </button>
      )}
    </span>
  );
}

function Stage({
  n,
  title,
  icon,
  right,
  children,
}: {
  n: string;
  title: string;
  icon: ReactNode;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Panel
      title={`${n} · ${title}`}
      right={
        <div className="flex items-center gap-2">
          {right}
          {icon}
        </div>
      }
    >
      <div className="space-y-3">{children}</div>
    </Panel>
  );
}

const label = "block text-[11px] text-muted-foreground";

const THEMES = "neon night drive, rain, chasing a lost signal";
const OLD: Record<string, string> = {
  genre: "og-mv-genre", bpm: "og-mv-bpm", duration: "og-mv-duration", themes: "og-mv-themes", songTitle: "og-mv-title", raw: "og-mv-lyrics-raw",
  audioFile: "og-mv-audio", cut: "og-mv-cut", look: "og-mv-look", scenes: "og-mv-scenes", vEngine: "og-mv-vengine", done: "og-mv-done", folder: "og-mv-folder",
};
defineTool(
  "musicvideo",
  plainTool(
    [...Object.keys(OLD), "step", "queued", "promptIds", "sunoTask", "audioUrls"],
    (s) => {
      const themes = String(s["themes"] ?? "").trim();
      const title = String(s["songTitle"] ?? "").trim();
      return title || String(s["raw"] ?? "").trim() || (s["scenes"] as unknown[] | undefined)?.length || (themes && themes !== THEMES) ? { title: title || themes || "Music video" } : null;
    },
    (s) => Boolean(s["busy"]),
    OLD,
  ),
);

export const MusicVideo = () => <ChatFrame tool="musicvideo">{(chat) => <VideoDesk chat={chat} />}</ChatFrame>;

function VideoDesk({ chat }: { chat: LiveChat }) {
  useConnectors();
  const ollamaUrl = connectors.configOf("ollama")["baseUrl"]?.trim() || OLLAMA_URL;
  const comfyUrl = connectors.configOf("comfyui")["baseUrl"]?.trim() || "http://127.0.0.1:8188";

  // ── engine health (auto-reconnect) ──
  const [installed, setInstalled] = useState<string[]>([]);
  const [ollama, setOllama] = useState<Health>({ state: "checking", detail: "connecting…" });
  const [comfy, setComfy] = useState<Health>({ state: "checking", detail: "connecting…" });
  const checkEngines = useCallback(async () => {
    setOllama((h) => (h.state === "online" ? h : { state: "checking", detail: "connecting…" }));
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const m = await listOllama(ollamaUrl, ctl.signal);
      setInstalled(m);
      setOllama({ state: "online", detail: `ready · ${m.length} models` });
    } catch (e) {
      setOllama({
        state: "offline",
        detail: ctl.signal.aborted
          ? "not answering"
          : e instanceof Error && !/fetch|network/i.test(e.message)
            ? e.message
            : "offline",
      });
    } finally {
      clearTimeout(t);
    }
    setComfy(
      (await pingComfy(comfyUrl))
        ? { state: "online", detail: "ready" }
        : { state: "offline", detail: "off · prompts only" },
    );
  }, [ollamaUrl, comfyUrl]);
  useEffect(() => {
    void checkEngines();
  }, [checkEngines]);
  useEffect(() => {
    // Retry every 10 s while offline, re-check every 60 s while online.
    const id = setInterval(() => void checkEngines(), ollama.state === "offline" ? 10_000 : 60_000);
    return () => clearInterval(id);
  }, [checkEngines, ollama.state]);
  const has = (tag: string) => installed.some((i) => sameTag(i, tag));
  const missing = (tag: string) => ollama.state === "online" && !has(tag);

  // ── Stage A state ──
  const [genre, setGenre] = useChatState(chat, "genre", "synthwave");
  const [bpm, setBpm] = useChatState(chat, "bpm", 110);
  const [duration, setDuration] = useChatState(chat, "duration", 90);
  const [themes, setThemes] = useChatState(
    chat, "themes",
    THEMES,
  );
  const [lyricModel, setLyricModel] = usePersistentState(
    "og-mv-lyric-model",
    LYRIC_ENGINES[0]!.tag,
  );
  const [songTitle, setSongTitle] = useChatState(chat, "songTitle", "");
  const [tier, setTier] = usePersistentState<Tier>("og-mv-tier", "ultra");
  const [raw, setRaw] = useChatState(chat, "raw", "");
  const lyrics = parseLyrics(raw);
  const style: LyricStyle = LYRIC_ENGINES.find((e) => e.tag === lyricModel)?.style ?? "cinematic";

  // Suno (provider-agnostic). The key stays in memory only.
  const [sunoUrl, setSunoUrl] = usePersistentState(
    "og-mv-suno-url",
    connectors.configOf("suno")["endpoint"] ?? "",
  );
  const [sunoBody, setSunoBody] = usePersistentState("og-mv-suno-body", DEFAULT_SUNO_BODY);
  const [sunoKey, setSunoKey] = useState("");
  const [sunoOut, setSunoOut] = useState("");
  const [sunoStatusUrl, setSunoStatusUrl] = usePersistentState("og-mv-suno-status", "");
  const [sunoTask, setSunoTask] = useChatState<string | null>(chat, "sunoTask", null);
  const [audioUrls, setAudioUrls] = useChatState<string[]>(chat, "audioUrls", []);
  const [audioFile, setAudioFile] = useChatState(chat, "audioFile", "suno_track.mp3");

  // ── Stage B state ──
  const [dirModel, setDirModel] = usePersistentState("og-mv-dir-model", DIRECTOR_ENGINES[0]!.tag);
  const [cut, setCut] = useChatState(chat, "cut", 5);
  const [look, setLook] = useChatState(
    chat, "look",
    "35mm anamorphic, volumetric cyan and amber light, cinematic grain",
  );
  const [scenes, setScenes] = useChatState<StoryScene[]>(chat, "scenes", []);
  const [dirRaw, setDirRaw] = useChatState(chat, "dirRaw", "");

  // ── Stage C/D state ──
  const [vEngine, setVEngine] = useChatState<VideoEngine>(chat, "vEngine", "ltxv");
  const [template, setTemplate] = usePersistentState("og-mv-template", "");
  const [done, setDone] = useChatState<number[]>(chat, "done", []);
  const [queued, setQueued] = useChatState<Record<number, string>>(chat, "queued", {});
  const [ffmpeg, setFfmpeg] = usePersistentState("og-mv-ffmpeg", "ffmpeg");
  const [folder, setFolder] = useChatState(chat, "folder", "");

  // Pick installed models once Ollama reports them (only if the saved choice isn't installed).
  useEffect(() => {
    if (ollama.state !== "online") return;
    if (!has(lyricModel)) setLyricModel(pickInstalled(LYRIC_ENGINES, installed));
    if (!has(dirModel)) setDirModel(pickInstalled(DIRECTOR_ENGINES, installed));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ollama.state, installed.join("|")]);

  // ── running ──
  const [busy, setBusy] = useChatState<null | "lyrics" | "story" | "suno" | "queue" | "all">(chat, "busy", null);
  const [err, setErr] = useChatState<string | null>(chat, "err", null);
  const abort = chatRef<AbortController | null>(chat, "abort", null);
  const stop = () => abort.current?.abort();
  const fail = (e: unknown, ctl: AbortController) => {
    setErr(ctl.signal.aborted ? "Stopped." : e instanceof Error ? e.message : String(e));
    if (!ctl.signal.aborted) report("engine", e, { tool: "musicvideo" });
  };

  const genLyrics = async (): Promise<string | null> => {
    const ctl = new AbortController();
    abort.current = ctl;
    setErr(null);
    setRaw("");
    try {
      return await streamOllama({
        baseUrl: ollamaUrl,
        model: lyricModel,
        signal: ctl.signal,
        temperature: style === "gritty" ? 0.95 : 0.8,
        messages: [
          { role: "system", content: lyricsSystemPrompt(style) },
          {
            role: "user",
            content: lyricsUserPrompt({
              title: songTitle,
              genre,
              bpm,
              themes,
              durationSec: duration,
              style,
            }),
          },
        ],
        onToken: (t) => setRaw((r) => r + t),
      });
    } catch (e) {
      fail(e, ctl);
      return null;
    }
  };

  const genStory = async (lyricText: string): Promise<StoryScene[] | null> => {
    const ctl = new AbortController();
    abort.current = ctl;
    setErr(null);
    setDirRaw("");
    try {
      const out = await streamOllama({
        baseUrl: ollamaUrl,
        model: dirModel,
        json: true,
        temperature: 0.4,
        signal: ctl.signal,
        messages: [
          {
            role: "user",
            content: storyboardPrompt({
              lyrics: lyricText,
              bpm,
              durationSec: duration,
              cutSec: cut,
              look,
            }),
          },
        ],
        onToken: (t) => setDirRaw((r) => r + t),
      });
      const parsed = parseStoryboard(out, cut);
      if (!parsed.length)
        throw new Error(
          "The director's answer wasn't valid storyboard JSON. Try again or switch to mistral-nemo:12b.",
        );
      setScenes(parsed);
      setDone([]);
      setQueued({});
      return parsed;
    } catch (e) {
      fail(e, ctl);
      return null;
    }
  };

  const batch = () => {
    try {
      return comfyBatch(vEngine, scenes, {
        cutSec: cut,
        ...(vEngine === "custom" ? { template } : {}),
      });
    } catch {
      setErr("Your custom workflow isn't valid JSON after filling the placeholders.");
      return null;
    }
  };

  const queueAll = async (list: StoryScene[] = scenes) => {
    const items =
      list === scenes
        ? batch()
        : comfyBatch(vEngine, list, { cutSec: cut, ...(vEngine === "custom" ? { template } : {}) });
    if (!items) return;
    const og = { id: newJobId(), kind: "video", title: songTitle.trim() || themes.slice(0, 60) || "Music video", total: items.length, chat: chat.id };
    for (const it of items) {
      const r = await queueComfy(comfyUrl, it.prompt, og);
      setQueued((q) => ({ ...q, [it.scene_id]: r.ok ? "queued" : r.message }));
      if (r.ok && r.promptId) setPromptIds((p) => ({ ...p, [it.scene_id]: r.promptId! }));
    }
  };

  // Ask ComfyUI every 5 s which queued scenes have finished, and tick them off automatically.
  const [promptIds, setPromptIds] = useChatState<Record<number, string>>(chat, "promptIds", {});
  useEffect(() => {
    const pending = Object.entries(promptIds).filter(([id]) => !done.includes(Number(id)));
    if (!pending.length || comfy.state !== "online") return;
    const t = setInterval(async () => {
      for (const [id, pid] of pending) {
        try {
          const res = await fetch(`${comfyUrl.replace(/\/+$/, "")}/history/${pid}`);
          if (res.ok && comfyFinished(await res.json(), pid)) {
            setDone((d) => (d.includes(Number(id)) ? d : [...d, Number(id)]));
            setQueued((q) => ({ ...q, [Number(id)]: "rendered" }));
          }
        } catch {
          /* ComfyUI busy or restarting: try again next tick */
        }
      }
    }, 5000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptIds, done.join(","), comfy.state, comfyUrl]);

  const run = async (what: NonNullable<typeof busy>, fn: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await fn();
    } finally {
      setBusy(null);
      abort.current = null;
    }
  };

  const runAll = () =>
    run("all", async () => {
      const text = await genLyrics();
      if (!text) return;
      const list = await genStory(parseLyrics(text).lyrics || text);
      if (list && comfy.state === "online" && TIER_DEFAULTS[tier].render) await queueAll(list);
    });

  const sendSuno = () =>
    run("suno", async () => {
      setErr(null);
      setSunoOut("");
      try {
        const body = fillSunoBody(sunoBody, {
          title: songTitle.trim() || lyrics.title || themes.slice(0, 60),
          style: lyrics.styleTags || `${genre}, ${bpm} BPM`,
          lyrics: lyrics.lyrics,
        });
        JSON.parse(body);
        const res = await fetch(sunoUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(sunoKey ? { Authorization: `Bearer ${sunoKey}` } : {}),
          },
          body,
        });
        const text = await res.text();
        setSunoOut(`HTTP ${res.status}\n${text.slice(0, 4000)}`);
        let reply: unknown = null;
        try {
          reply = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        setSunoTask(sunoTaskId(reply));
        setAudioUrls(sunoAudioUrls(text));
      } catch (e) {
        setErr(
          e instanceof SyntaxError
            ? "The Suno request body isn't valid JSON."
            : `Suno request failed: ${e instanceof Error ? e.message : e} (the provider may block browser calls: CORS)`,
        );
      }
    });

  const script = stitchBatch(scenes, { ffmpeg, audio: audioFile, folder });
  const pct = scenes.length ? Math.round((done.length / scenes.length) * 100) : 0;
  // One stage at a time (or all four side by side on a big screen).
  const [step, setStep] = useChatState<"A" | "B" | "C" | "D">(chat, "step", "A");
  const [showAll, setShowAll] = usePersistentState("og-mv-all", false);
  const STEPS = [
    { id: "A", label: "Lyrics", done: !!raw.trim() },
    { id: "B", label: "Scenes", done: scenes.length > 0 },
    { id: "C", label: "Render", done: scenes.length > 0 && done.length >= scenes.length },
    { id: "D", label: "Stitch", done: false },
  ] as const;
  const shown = (id: string) => (showAll || step === id ? "" : "hidden");
  const nextStep = (id: "A" | "B" | "C") => (
    <div className={cn("flex justify-end", showAll && "hidden")}>
      <Btn variant="ghost" onClick={() => setStep(id === "A" ? "B" : id === "B" ? "C" : "D")}>
        Next: {id === "A" ? "Scenes" : id === "B" ? "Render" : "Stitch"}{" "}
        <ChevronRight className="ml-1 inline h-3 w-3" />
      </Btn>
    </div>
  );
  const offline = ollama.state !== "online";

  // Optional: poll the provider's status URL ({{id}} = the task id) until audio URLs appear.
  const checkSuno = async () => {
    if (!sunoStatusUrl || !sunoTask) return false;
    try {
      const res = await fetch(sunoStatusUrl.replace(/\{\{id\}\}/g, encodeURIComponent(sunoTask)), {
        headers: sunoKey ? { Authorization: `Bearer ${sunoKey}` } : {},
      });
      const text = await res.text();
      setSunoOut(`Status HTTP ${res.status}\n${text.slice(0, 4000)}`);
      const urls = sunoAudioUrls(text);
      if (urls.length) setAudioUrls(urls);
      return urls.length > 0;
    } catch (e) {
      setErr(`Suno status check failed: ${e instanceof Error ? e.message : e}`);
      return true;
    }
  };
  useEffect(() => {
    if (!sunoTask || !sunoStatusUrl || audioUrls.length) return;
    let tries = 0;
    const t = setInterval(async () => {
      tries += 1;
      if ((await checkSuno()) || tries >= 36) clearInterval(t); // up to ~6 minutes
    }, 10_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sunoTask, sunoStatusUrl, audioUrls.length]);

  // Follow the drive's hardware scan (RTX 5080 → Ultra) unless you switch tier yourself.
  const drive = useDriveLink();
  const pickedTier = useRef(false);
  const scanTier = drive.status?.tier;
  useEffect(() => {
    if (scanTier && !pickedTier.current && scanTier !== tier) chooseTier(scanTier);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanTier]);

  const chooseTier = (t: Tier) => {
    setTier(t);
    setLyricModel(TIER_DEFAULTS[t].lyric);
    setDirModel(TIER_DEFAULTS[t].director);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Dot label="AI engine" h={ollama} onRetry={() => void checkEngines()} />
        <Dot label="Video renderer" h={comfy} onRetry={() => void checkEngines()} />
        <div
          className="flex overflow-hidden rounded-full border border-border font-mono text-[11px]"
          role="group"
          aria-label="Hardware tier"
        >
          {(Object.keys(TIER_DEFAULTS) as Tier[]).map((t) => (
            <button
              key={t}
              onClick={() => {
                pickedTier.current = true;
                chooseTier(t);
              }}
              className={cn(
                "px-2.5 py-1",
                tier === t
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {TIER_DEFAULTS[t].label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex gap-2">
          {busy ? (
            <Btn variant="danger" onClick={stop}>
              <Square className="mr-1 inline h-3 w-3" />
              Stop
            </Btn>
          ) : (
            <Btn onClick={runAll} disabled={offline} className="flex items-center gap-1">
              <Play className="h-3 w-3" />
              Run full pipeline
            </Btn>
          )}
        </div>
      </div>
      {offline && ollama.state === "offline" && (
        <p className="rounded border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs">
          The AI engine on your drive isn't answering. Plug in the drive (or turn on the laptop with
          it in); this page reconnects by itself. Render prompts (C) and the stitch script (D) still
          work without it.
        </p>
      )}
      {err && (
        <p
          role="alert"
          className="rounded border border-destructive/50 bg-destructive/10 px-3 py-2 font-mono text-xs text-destructive"
        >
          {err}
        </p>
      )}

      <nav aria-label="Music video steps" className="flex flex-wrap items-center gap-2">
        <ol className="og-hairline flex min-w-0 flex-1 items-center gap-1 overflow-x-auto rounded-2xl bg-background/40 p-1">
          {STEPS.map((st, i) => (
            <li key={st.id} className="flex flex-1 items-center gap-1">
              <button
                onClick={() => {
                  setStep(st.id);
                  setShowAll(false);
                }}
                aria-current={!showAll && step === st.id ? "step" : undefined}
                className={cn(
                  "flex w-full items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-xs font-semibold transition",
                  !showAll && step === st.id
                    ? "og-gradient text-primary-foreground shadow-md shadow-primary/30"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span
                  className={cn(
                    "flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px]",
                    st.done ? "border-success bg-success/20 text-success" : "border-current",
                  )}
                >
                  {st.done ? <Check className="h-3 w-3" /> : st.id}
                </span>
                {st.label}
                {st.id === "C" && scenes.length > 0 && (
                  <span className="font-mono text-[10px] opacity-80">{pct}%</span>
                )}
              </button>
              {i < STEPS.length - 1 && (
                <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
              )}
            </li>
          ))}
        </ol>
        <button
          onClick={() => setShowAll(!showAll)}
          aria-pressed={showAll}
          className="hidden items-center gap-1 rounded-lg border border-border px-2.5 py-2 text-xs text-muted-foreground hover:text-foreground xl:flex"
        >
          <LayoutGrid className="h-3.5 w-3.5" /> {showAll ? "One step" : "All steps"}
        </button>
      </nav>

      <div className={cn("grid gap-3", showAll && "xl:grid-cols-2")}>
        {/* ── Stage A ── */}
        <div className={cn("space-y-2", shown("A"))}>
          <Stage
            n="A"
            title="Lyrics & Track Structure"
            icon={<Music2 className="h-4 w-4 text-primary" />}
          >
            <label className={label}>
              Song title (optional)
              <input
                className={inputCls}
                value={songTitle}
                placeholder="Let the model name it"
                onChange={(e) => setSongTitle(e.target.value)}
              />
            </label>
            <div className="grid grid-cols-3 gap-2">
              <label className={label}>
                Genre / style
                <input
                  className={inputCls}
                  value={genre}
                  onChange={(e) => setGenre(e.target.value)}
                />
              </label>
              <label className={label}>
                BPM
                <input
                  type="number"
                  min={40}
                  max={220}
                  className={inputCls}
                  value={bpm}
                  onChange={(e) => setBpm(Number(e.target.value) || 100)}
                />
              </label>
              <label className={label}>
                Length (s)
                <input
                  type="number"
                  min={10}
                  max={600}
                  className={inputCls}
                  value={duration}
                  onChange={(e) => setDuration(Number(e.target.value) || 90)}
                />
              </label>
            </div>
            <label className={label}>
              Core themes
              <input
                className={inputCls}
                value={themes}
                onChange={(e) => setThemes(e.target.value)}
              />
            </label>
            <label className={label}>
              Lyric engine
              <select
                className={inputCls}
                value={lyricModel}
                onChange={(e) => setLyricModel(e.target.value)}
              >
                {LYRIC_ENGINES.map((m) => (
                  <option key={m.tag} value={m.tag}>
                    {m.label} ({m.tag}){missing(m.tag) ? " · not installed" : ""}
                  </option>
                ))}
              </select>
            </label>
            <Btn
              onClick={() => void run("lyrics", genLyrics)}
              disabled={!!busy || offline}
              className="flex w-full items-center justify-center gap-1"
            >
              {busy === "lyrics" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Wand2 className="h-3 w-3" />
              )}
              Write lyrics
            </Btn>
            <textarea
              className={cn(inputCls, "min-h-[180px]")}
              placeholder="Lyrics appear here as they're written; you can edit them."
              value={raw}
              onChange={(e) => setRaw(e.target.value)}
            />
            {(lyrics.title || lyrics.sections.length > 0) && (
              <div className="space-y-1 text-xs">
                {lyrics.title && (
                  <div>
                    <span className="text-muted-foreground">Title:</span> {lyrics.title}
                  </div>
                )}
                {lyrics.styleTags && (
                  <div>
                    <span className="text-muted-foreground">Style:</span> {lyrics.styleTags}
                  </div>
                )}
                <div className="flex flex-wrap gap-1">
                  {lyrics.sections.map((s, i) => (
                    <span key={i} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                      {s}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <details className="rounded border border-border p-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">
                Send to Suno (your API provider)
              </summary>
              <div className="mt-2 space-y-2">
                <label className={label}>
                  API endpoint (POST)
                  <input
                    className={inputCls}
                    placeholder="https://your-suno-provider/api/generate"
                    value={sunoUrl}
                    onChange={(e) => setSunoUrl(e.target.value)}
                  />
                </label>
                <label className={label}>
                  API key (kept for this session only, never saved)
                  <input
                    type="password"
                    className={inputCls}
                    value={sunoKey}
                    onChange={(e) => setSunoKey(e.target.value)}
                  />
                </label>
                <label className={label}>
                  Request body: {"{{title}} {{style}} {{lyrics}}"} are filled in
                  <textarea
                    className={cn(inputCls, "min-h-[110px]")}
                    value={sunoBody}
                    onChange={(e) => setSunoBody(e.target.value)}
                  />
                </label>
                <Btn
                  variant="blue"
                  onClick={sendSuno}
                  disabled={!!busy || !sunoUrl || !lyrics.lyrics}
                  className="flex items-center gap-1"
                >
                  <Send className="h-3 w-3" />
                  Generate Audio Master
                </Btn>
                <label className={label}>
                  Status URL (optional, GET; {"{{id}}"} = task id from the reply)
                  {sunoTask ? ` · task ${sunoTask}` : ""}
                  <input
                    className={inputCls}
                    placeholder="https://your-suno-provider/api/status?taskId={{id}}"
                    value={sunoStatusUrl}
                    onChange={(e) => setSunoStatusUrl(e.target.value)}
                  />
                </label>
                {sunoTask && sunoStatusUrl && !audioUrls.length && (
                  <Btn variant="ghost" onClick={() => void checkSuno()}>
                    Check status now (auto every 10 s)
                  </Btn>
                )}
                {audioUrls.map((u) => (
                  <div key={u} className="space-y-1">
                    <audio controls src={u} className="w-full" />
                    <a
                      href={u}
                      download={audioFile}
                      target="_blank"
                      rel="noreferrer"
                      className="font-mono text-[10px] text-primary underline"
                    >
                      Download as {audioFile}
                    </a>
                  </div>
                ))}
                {sunoOut && (
                  <pre className="max-h-40 overflow-auto rounded bg-background p-2 font-mono text-[10px]">
                    {sunoOut}
                  </pre>
                )}
                <label className={label}>
                  Downloaded audio file name (used in Stage D)
                  <input
                    className={inputCls}
                    value={audioFile}
                    onChange={(e) => setAudioFile(e.target.value)}
                  />
                </label>
              </div>
            </details>
          </Stage>
          {nextStep("A")}
        </div>

        {/* ── Stage B ── */}
        <div className={cn("space-y-2", shown("B"))}>
          <Stage
            n="B"
            title="Scene Director · JSON Storyboard"
            icon={<Clapperboard className="h-4 w-4 text-primary" />}
            right={
              scenes.length > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {scenes.length} scenes
                </span>
              )
            }
          >
            <div className="grid grid-cols-3 gap-2">
              <label className={cn(label, "col-span-2")}>
                Director engine
                <select
                  className={inputCls}
                  value={dirModel}
                  onChange={(e) => setDirModel(e.target.value)}
                >
                  {DIRECTOR_ENGINES.map((m) => (
                    <option key={m.tag} value={m.tag}>
                      {m.label}
                      {missing(m.tag) ? " · not installed" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className={label}>
                Cut length (s)
                <input
                  type="number"
                  min={2}
                  max={20}
                  className={inputCls}
                  value={cut}
                  onChange={(e) => setCut(Math.max(2, Number(e.target.value) || 5))}
                />
              </label>
            </div>
            <label className={label}>
              Visual look (kept consistent across scenes)
              <input className={inputCls} value={look} onChange={(e) => setLook(e.target.value)} />
            </label>
            <Btn
              onClick={() => void run("story", () => genStory(lyrics.lyrics || raw))}
              disabled={!!busy || offline || !raw.trim()}
              className="flex w-full items-center justify-center gap-1"
            >
              {busy === "story" ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Clapperboard className="h-3 w-3" />
              )}
              Direct {sceneCount(duration, cut)} scenes
            </Btn>
            {busy === "story" && (
              <pre className="max-h-28 overflow-auto rounded bg-background p-2 font-mono text-[10px] text-muted-foreground">
                {dirRaw || "Thinking…"}
              </pre>
            )}
            {scenes.length > 0 && (
              <>
                <ol className="max-h-[340px] space-y-2 overflow-auto pr-1">
                  {scenes.map((s) => (
                    <li
                      key={s.scene_id}
                      className="rounded border border-border bg-card p-2 text-xs"
                    >
                      <div className="mb-1 flex justify-between font-mono text-[10px] text-muted-foreground">
                        <span>
                          #{s.scene_id} · {s.shot_type}
                        </span>
                        <span>{s.time_range}</span>
                      </div>
                      {s.lyric_sync && (
                        <div className="font-mono text-[10px] text-secondary">{s.lyric_sync}</div>
                      )}
                      <div>{s.action_description}</div>
                      <textarea
                        className={cn(inputCls, "mt-1 min-h-[52px] text-[11px]")}
                        value={s.diffusion_prompt}
                        onChange={(e) =>
                          setScenes(
                            scenes.map((x) =>
                              x.scene_id === s.scene_id
                                ? { ...x, diffusion_prompt: e.target.value }
                                : x,
                            ),
                          )
                        }
                      />
                    </li>
                  ))}
                </ol>
                <div className="flex flex-wrap gap-2">
                  <Btn variant="ghost" onClick={() => copy(JSON.stringify(scenes, null, 2))}>
                    <Copy className="mr-1 inline h-3 w-3" />
                    Copy JSON
                  </Btn>
                  <Btn
                    variant="ghost"
                    onClick={() =>
                      download(
                        "storyboard.json",
                        JSON.stringify(scenes, null, 2),
                        "application/json",
                      )
                    }
                  >
                    <Download className="mr-1 inline h-3 w-3" />
                    storyboard.json
                  </Btn>
                </div>
              </>
            )}
          </Stage>
          {nextStep("B")}
        </div>

        {/* ── Stage C ── */}
        <div className={cn("space-y-2", shown("C"))}>
          <Stage
            n="C"
            title="ComfyUI Batch Payload · Ready for RTX 5080 Docked Render"
            icon={<Film className="h-4 w-4 text-primary" />}
            right={
              scenes.length > 0 && (
                <span className="font-mono text-[10px] text-muted-foreground">
                  {done.length}/{scenes.length} rendered
                </span>
              )
            }
          >
            <label className={label}>
              Video model
              <select
                className={inputCls}
                value={vEngine}
                onChange={(e) => setVEngine(e.target.value as VideoEngine)}
              >
                <option value="ltxv">LTX-Video (fast, 24 fps)</option>
                <option value="wan21">Wan 2.1 T2V 14B fp8 (quality, 16 fps)</option>
                <option value="custom">My own workflow (exported from ComfyUI)</option>
              </select>
            </label>
            {!TIER_DEFAULTS[tier].render && (
              <p className="rounded border border-warning/50 bg-warning/10 px-2 py-1.5 text-[11px]">
                Portable mode: video rendering is a Stationary / Docked task. Export{" "}
                <code>workflow_api.json</code> and <code>stitch_video.bat</code> now; queue the
                render when the RTX 5080 is connected.
              </p>
            )}
            <label className={label}>
              ComfyUI server address
              <input
                className={inputCls}
                value={comfyUrl}
                onChange={(e) => connectors.setField("comfyui", "baseUrl", e.target.value)}
              />
            </label>
            {vEngine === "custom" ? (
              <label className={label}>
                Paste ComfyUI Workflow → Export (API). Use{" "}
                {"{{positive}} {{negative}} {{filename}} {{seed}} {{frames}} {{fps}}"} where the
                values go.
                <textarea
                  className={cn(inputCls, "min-h-[110px] text-[10px]")}
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                />
              </label>
            ) : (
              <p className="text-[11px] text-muted-foreground">
                Built-in graph uses ComfyUI core video nodes and default model file names. If
                ComfyUI reports a missing node or file, export your working workflow and choose “My
                own workflow”.
              </p>
            )}
            {scenes.length === 0 ? (
              <p className="text-xs text-muted-foreground">Direct the scenes in Stage B first.</p>
            ) : (
              <>
                <div className="h-2 overflow-hidden rounded bg-muted">
                  <div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} />
                </div>
                <ul className="max-h-[220px] space-y-1 overflow-auto text-xs">
                  {scenes.map((s) => (
                    <li key={s.scene_id} className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        aria-label={`Scene ${s.scene_id} rendered`}
                        checked={done.includes(s.scene_id)}
                        onChange={(e) =>
                          setDone(
                            e.target.checked
                              ? [...done, s.scene_id]
                              : done.filter((d) => d !== s.scene_id),
                          )
                        }
                      />
                      <span className="font-mono">scene {s.scene_id}</span>
                      <span className="truncate text-muted-foreground">
                        {s.time_range} · {s.shot_type}
                      </span>
                      {queued[s.scene_id] && (
                        <span
                          className={cn(
                            "ml-auto font-mono text-[10px]",
                            queued[s.scene_id] === "queued" ? "text-primary" : "text-destructive",
                          )}
                        >
                          {queued[s.scene_id]}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <Btn
                    variant="ghost"
                    onClick={() => {
                      const b = batch();
                      if (b)
                        download(
                          "workflow_api.json",
                          JSON.stringify(b, null, 2),
                          "application/json",
                        );
                    }}
                  >
                    <Download className="mr-1 inline h-3 w-3" />
                    workflow_api.json
                  </Btn>
                  <Btn
                    variant="blue"
                    onClick={() => void run("queue", () => queueAll())}
                    disabled={!!busy || comfy.state !== "online" || !TIER_DEFAULTS[tier].render}
                  >
                    {busy === "queue" ? (
                      <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
                    ) : (
                      <Send className="mr-1 inline h-3 w-3" />
                    )}
                    Send to ComfyUI Queue
                  </Btn>
                </div>
              </>
            )}
          </Stage>
          {nextStep("C")}
        </div>

        {/* ── Stage D ── */}
        <div className={cn("space-y-2", shown("D"))}>
          <Stage
            n="D"
            title="FFmpeg Stitch Script"
            icon={<Terminal className="h-4 w-4 text-primary" />}
          >
            <div className="grid grid-cols-2 gap-2">
              <label className={label}>
                FFmpeg (name or full path)
                <input
                  className={inputCls}
                  value={ffmpeg}
                  onChange={(e) => setFfmpeg(e.target.value)}
                  placeholder="ffmpeg (or <drive>:\OFFLINE AI\ffmpeg\bin\ffmpeg.exe)"
                />
              </label>
              <label className={label}>
                Clips folder (blank = next to the script)
                <input
                  className={inputCls}
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  placeholder="blank = next to the script (e.g. ComfyUI\output)"
                />
              </label>
            </div>
            {scenes.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                The script is built from your Stage B scenes.
              </p>
            ) : (
              <>
                <pre className="max-h-[260px] overflow-auto rounded bg-background p-2 font-mono text-[10px] leading-relaxed">
                  {script}
                </pre>
                <div className="flex flex-wrap gap-2">
                  <Btn onClick={() => copy(script)}>
                    <Copy className="mr-1 inline h-3 w-3" />
                    Copy Batch Script
                  </Btn>
                  <Btn variant="ghost" onClick={() => download("stitch_video.bat", script)}>
                    <Download className="mr-1 inline h-3 w-3" />
                    stitch_video.bat
                  </Btn>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Save it in the clips folder and double-click. It picks the newest take of each
                  scene, joins them without re-encoding, then adds <code>{audioFile}</code> as the
                  soundtrack → <code>final_master_music_video.mp4</code>.
                </p>
              </>
            )}
          </Stage>
        </div>
      </div>
    </div>
  );
}
