import { newJobId, useJobs } from "@/lib/jobs";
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
  Upload,
  Wand2,
  Check,
  ChevronRight,
  LayoutGrid,
} from "lucide-react";
import { Panel, Btn, inputCls } from "./ui";
import { cn } from "@/lib/utils";
import { connectors, useConnectors } from "@/lib/connectors";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { prepareEngine, useDriveLink } from "@/lib/drive-link";
import { FilmPanel, MakerNote, MediaPlayer, newSong, Pick, renderSong, sendFile, SongCredit, useFilm, useMaker, whyNot, type SongJob } from "./MediaKit";
import { RenderPanel } from "./ImageGen";
import type { RenderStatus } from "@/lib/comfy-progress";
import { randomSeed } from "@/lib/image-gen";
import {
  clipCount, clock, DEFAULT_SECONDS, filmBody, filmTime, isAudio, paceKey, SHAPES, shotsFrom, sizeFor, SONG_LENGTHS, songStyle, writeShots,
  type ClipEngine, type OutFile, type ShapeId,
} from "@/lib/media-gen";
import { report } from "@/lib/error-log";
import { pingComfy, queueComfy } from "@/lib/music-video";
import {
  DEFAULT_SUNO_BODY,
  DIRECTOR_ENGINES,
  LYRIC_ENGINES,
  OLLAMA_URL,
  comfyFinished,
  sunoAudioUrls,
  sunoTaskId,
  comfyBatch,
  fillSunoBody,
  lyricsSystemPrompt,
  lyricsUserPrompt,
  listOllama,
  parseLyrics,
  pickInstalled,
  sameTag,
  stitchBatch,
  streamOllama,
  type LyricStyle,
  type StoryScene,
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
    [...Object.keys(OLD), "step", "queued", "promptIds", "sunoTask", "audioUrls", "song", "songLength", "songJob", "shape", "sharp", "reuse", "perform", "filmId", "film", "made"],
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

  const drive = useDriveLink();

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
        : { state: "offline", detail: "off" },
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
  const [duration, setDuration] = useChatState(chat, "duration", DEFAULT_SECONDS);
  const [themes, setThemes] = useChatState(
    chat, "themes",
    THEMES,
  );
  const [lyricModel, setLyricModel] = usePersistentState(
    "og-mv-lyric-model",
    LYRIC_ENGINES[0]!.tag,
  );
  const [songTitle, setSongTitle] = useChatState(chat, "songTitle", "");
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
  const [saved, setVEngine] = useChatState<string>(chat, "vEngine", "wan22");
  // Chats from before 24 Dec 2026 name the two older models.
  const vEngine: ClipEngine | "custom" = saved === "custom" ? "custom" : saved === "ltx23" ? "ltx23" : "wan22";
  const [shape, setShape] = useChatState<ShapeId>(chat, "shape", "wide");
  const [sharp, setSharp] = useChatState(chat, "sharp", false);
  const [reuse, setReuse] = useChatState(chat, "reuse", false);
  const [perform, setPerform] = useChatState(chat, "perform", true);
  const maker = useMaker();
  const film = useFilm(chat, songTitle.trim() || themes);
  const pack = vEngine === "ltx23" ? "sound" : "video";
  const cantFilm = whyNot(maker, pack);
  const cantSing = whyNot(maker, "song");
  // The song: made here, or a file of your own.
  const [song, setSong] = useChatState<OutFile | null>(chat, "song", null);
  const [songLength, setSongLength] = useChatState<number | null>(chat, "songLength", null);
  const [songJob, setSongJob] = useChatState<SongJob | null>(chat, "songJob", null);
  const [render, setRender] = useChatState<RenderStatus | null>(chat, "render", null);
  const [elapsed, setElapsed] = useState(0);
  const songFile = useRef<HTMLInputElement>(null);
  /** The film is as long as the song. */
  const length = (song && songLength) || duration;
  const n = clipCount(length, cut, reuse);
  const [w, h] = sizeFor(shape, sharp, vEngine === "ltx23" ? "ltx23" : "wan22");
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
  const [busy, setBusy] = useChatState<null | "lyrics" | "story" | "suno" | "queue" | "all" | "song" | "film">(chat, "busy", null);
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

  const genStory = async (lyricText: string, seconds = length): Promise<StoryScene[] | null> => {
    const ctl = new AbortController();
    abort.current = ctl;
    setErr(null);
    setDirRaw("");
    const count = clipCount(seconds, cut, reuse);
    try {
      const parsed = await writeShots({
        baseUrl: ollamaUrl, model: dirModel, idea: themes, lyrics: lyricText, look, n: count, cut, bpm, signal: ctl.signal,
        onProgress: (d) => setDirRaw(`${Math.min(d, count)} of ${count} scenes`),
      });
      setScenes(parsed);
      setDone([]);
      setQueued({});
      return parsed;
    } catch (e) {
      fail(e, ctl);
      return null;
    }
  };

  /** Sing it: the lyrics as they stand become a whole song on the Pocket 4. */
  const genSong = async (text: string): Promise<{ file: OutFile } | null> => {
    const ctl = new AbortController();
    abort.current = ctl;
    setErr(null);
    try {
      if (cantSing || !maker.peer) throw new Error(cantSing ?? "The Pocket 4 isn't answering.");
      const now = parseLyrics(text);
      const j = newSong({
        title: songTitle.trim() || now.title || themes.slice(0, 60),
        words: now.lyrics || text,
        sound: songStyle({ style: `${genre}, ${bpm} BPM`, written: now.styleTags, language: "English", instrumental: false }),
        seconds: duration,
      });
      const [file] = await renderSong(j, {
        peer: maker.peer, comfyUrl, chat: chat.id, signal: ctl.signal, onStatus: setRender, onStart: () => setSongJob(j),
        driveBase: drive.mode === "local" || drive.mode === "remote" ? drive.base : null,
      }).finally(() => (setSongJob(null), setRender(null)));
      if (!file) return null;
      setSongLength(null);
      setSong(file);
      return { file };
    } catch (e) {
      fail(e, ctl);
      return null;
    }
  };
  // A song that finished after this page was closed.
  const ended = useJobs().find((j) => j.id === songJob?.id && j.state !== "running");
  useEffect(() => {
    if (!ended || !songJob || abort.current) return;
    setSongJob(null);
    const file = ended.files.find((f) => isAudio(f.filename));
    if (file) (setSongLength(null), setSong(file));
    else if (ended.error) setErr(ended.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended?.id]);
  const singing = busy !== null && render !== null;
  useEffect(() => {
    if (!singing) return;
    const t0 = Date.now();
    setElapsed(0);
    const t = setInterval(() => setElapsed((Date.now() - t0) / 1000), 500);
    return () => clearInterval(t);
  }, [singing]);

  const useOwnSong = (f: File) =>
    run("song", async () => {
      const ctl = new AbortController();
      setErr(null);
      try {
        if (!maker.peer) throw new Error("Your own song needs the Pocket 4 on and docked, so it can go in the video.");
        const sent = await sendFile(maker.peer, f, `og-song-${newJobId().slice(0, 8)}.${f.name.split(".").pop()?.toLowerCase() || "mp3"}`);
        setSongLength(null);
        setSong(sent);
      } catch (e) {
        fail(e, ctl);
      }
    });

  /** The whole video on the Pocket 4: pictures, clips, then one film with the song on it. */
  const makeFilm = async (list: StoryScene[], track: OutFile | null = song) => {
    const ctl = new AbortController();
    abort.current = ctl;
    setErr(null);
    try {
      if (vEngine === "custom") return await queueAll(list);
      if (cantFilm || !maker.peer) throw new Error(cantFilm ?? "The Pocket 4 isn't answering.");
      prepareEngine("image");
      await film.start(maker.peer, filmBody({
        id: newJobId(), title: songTitle.trim() || lyrics.title || themes.slice(0, 80) || "Music video", chat: chat.id, engine: vEngine, shape, sharp, cut,
        shots: shotsFrom(list), seed: randomSeed() % 2 ** 32, song: track, perform,
      }));
    } catch (e) {
      fail(e, ctl);
    }
  };

  const batch = () => {
    try {
      return comfyBatch(scenes, { cutSec: cut, template });
    } catch {
      setErr("Your custom workflow isn't valid JSON after filling the placeholders.");
      return null;
    }
  };

  const queueAll = async (list: StoryScene[] = scenes) => {
    const items = list === scenes ? batch() : comfyBatch(list, { cutSec: cut, template });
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

  /** Idea to finished video: lyrics, song, scenes, film. What's already there is kept. */
  const runAll = () =>
    run("all", async () => {
      const text = raw.trim() ? raw : await genLyrics();
      if (!text) return;
      let track = song;
      let seconds = length;
      if (!track) {
        const made = await genSong(text);
        if (!made) return;
        track = made.file;
        seconds = duration;
      }
      setStep("B");
      const list = scenes.length === clipCount(seconds, cut, reuse) ? scenes : await genStory(parseLyrics(text).lyrics || text, seconds);
      if (!list) return;
      setStep("C");
      await makeFilm(list, track);
    });
  // A clear request from Create ("make a music video about…") starts by itself, once.
  const [go, setGo] = useChatState(chat, "go", false);
  const allRef = useRef(runAll);
  allRef.current = runAll;
  const ready = maker.checking || (maker.peer && !maker.media) || ollama.state === "checking" ? null : !cantSing && !cantFilm && ollama.state === "online";
  useEffect(() => {
    if (!go || ready === null || busy) return;
    setGo(false);
    if (ready) setTimeout(() => void allRef.current(), 0);
    else setErr("Not started yet. Your idea is filled in, so press Make it all when everything is ready.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [go, ready, busy]);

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
  const [step, setStep] = useChatState<"A" | "B" | "C" | "D">(chat, "step", "A"); // D: chats from before the video was joined by itself
  const [showAll, setShowAll] = usePersistentState("og-mv-all", false);
  const STEPS = [
    { id: "A", label: "Song", done: Boolean(song) },
    { id: "B", label: "Scenes", done: scenes.length > 0 },
    { id: "C", label: "Video", done: film.made.length > 0 },
  ] as const;
  const shown = (id: string) => (showAll || step === id || (id === "C" && step === "D") ? "" : "hidden");
  const nextStep = (id: "A" | "B") => (
    <div className={cn("flex justify-end", showAll && "hidden")}>
      <Btn variant="ghost" onClick={() => setStep(id === "A" ? "B" : "C")}>
        Next: {id === "A" ? "Scenes" : "Video"} <ChevronRight className="ml-1 inline h-3 w-3" />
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

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Dot label="AI engine" h={ollama} onRetry={() => void checkEngines()} />
        <Dot label="Video renderer" h={comfy} onRetry={() => void checkEngines()} />
        <div className="ml-auto flex gap-2">
          {busy ? (
            <Btn variant="danger" onClick={stop}>
              <Square className="mr-1 inline h-3 w-3" />
              Stop
            </Btn>
          ) : (
            <Btn onClick={runAll} disabled={offline || film.going || Boolean(cantSing && !song) || Boolean(vEngine !== "custom" && cantFilm)} className="flex items-center gap-1">
              <Play className="h-3 w-3" />
              Make it all
            </Btn>
          )}
        </div>
      </div>
      {offline && ollama.state === "offline" && (
        <p className="rounded border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs">
          The AI engine on your drive isn't answering. Plug in the drive (or turn on the laptop with
          it in); this page reconnects by itself. Finished videos still play.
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
                {vEngine === "custom" && st.id === "C" && scenes.length > 0 && (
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
            title="Lyrics and song"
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
                Length (seconds)
                <input
                  type="number"
                  min={10}
                  max={600}
                  list="og-mv-lengths"
                  className={inputCls}
                  value={duration}
                  onChange={(e) => setDuration(Math.min(600, Number(e.target.value)) || DEFAULT_SECONDS)}
                />
                <datalist id="og-mv-lengths">{SONG_LENGTHS.map((x) => <option key={x} value={x} label={clock(x)} />)}</datalist>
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
            <div className="space-y-2 rounded-lg border border-border p-3">
              <p className="text-xs font-semibold text-foreground">The song</p>
              {song && <MediaPlayer key={song.filename} file={song} title={songTitle.trim() || lyrics.title || "Your song"} auto onLength={(x) => setSongLength(x)} />}
              {song && songLength ? <p className="text-xs text-muted-foreground">{clock(songLength)} long. The video will match it.</p> : null}
              {!song && <MakerNote maker={maker} pack="song" />}
              {singing ? (
                <RenderPanel status={render} elapsed={elapsed} onStop={stop} />
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Btn disabled={!!busy || !!cantSing || !raw.trim()} onClick={() => void run("song", () => genSong(raw))}>
                    <Music2 className="mr-1 inline h-3 w-3" aria-hidden /> {song ? "Make another" : "Make the song"}
                  </Btn>
                  <Btn variant="ghost" disabled={!!busy} onClick={() => songFile.current?.click()}>
                    {busy === "song" ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden /> : <Upload className="mr-1 inline h-3 w-3" aria-hidden />} Use my own song
                  </Btn>
                  <input ref={songFile} type="file" accept="audio/*" className="sr-only" tabIndex={-1} aria-label="Use my own song" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void useOwnSong(f); }} />
                </div>
              )}
              {songJob && !busy && <p role="status" className="text-xs text-muted-foreground">The song is still being made on the Pocket 4. It shows up here when it's done.</p>}
              <SongCredit />
            </div>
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
                  Downloaded audio file name (used by the join script)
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
            title="Scenes"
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
                  max={vEngine === "wan22" ? 5 : 10}
                  className={inputCls}
                  value={cut}
                  onChange={(e) => setCut(Math.min(vEngine === "wan22" ? 5 : 10, Math.max(2, Number(e.target.value) || 5)))}
                />
              </label>
            </div>
            <label className={label}>
              Visual look (kept consistent across scenes)
              <input className={inputCls} value={look} onChange={(e) => setLook(e.target.value)} />
            </label>
            <Pick
              label="Scenes" value={reuse ? "twice" : "new"} onPick={(v) => setReuse(v === "twice")}
              options={[{ id: "new", label: "Every scene new" }, { id: "twice", label: "Show each twice, half the time to make" }]}
            />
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
              Plan {n} scenes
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
          <Stage n="C" title="Video" icon={<Film className="h-4 w-4 text-primary" />}>
            {film.made.map((c, i) => c.img && <MediaPlayer key={c.id} file={c.img} title={c.prompt} auto={i === 0} />)}
            <Pick
              label="Video model" value={vEngine} onPick={(v) => setVEngine(v)} disabled={film.going}
              options={[{ id: "wan22", label: "Wan 2.2" }, { id: "ltx23", label: "LTX-2.3, sings along" }, { id: "custom", label: "My own workflow" }]}
            />
            {vEngine !== "custom" ? (
              <>
                <Pick label="Shape" value={shape} onPick={setShape} disabled={film.going} options={SHAPES.map((x) => ({ id: x.id, label: x.label, hint: x.hint }))} />
                <Pick label="Quality" value={sharp ? "sharp" : "fast"} onPick={(v) => setSharp(v === "sharp")} disabled={film.going} options={[{ id: "fast", label: "Fast" }, { id: "sharp", label: "Sharper, slower" }]} />
                {vEngine === "ltx23" && (
                  <>
                    <Pick label="People in the video" value={perform ? "yes" : "no"} onPick={(v) => setPerform(v === "yes")} disabled={film.going} options={[{ id: "yes", label: "Move to the song" }, { id: "no", label: "Don't follow it" }]} />
                    <p className="text-xs text-muted-foreground">A very big model, so it may be slow on the Pocket 4.</p>
                  </>
                )}
                <MakerNote maker={maker} pack={pack} />
                {film.going ? (
                  <FilmPanel film={film} />
                ) : (
                  <>
                    <Btn className="w-full" disabled={!!busy || !!cantFilm || !scenes.length} onClick={() => void run("film", () => makeFilm(scenes))}>
                      {busy === "film" ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden /> : <Film className="mr-1 inline h-3 w-3" aria-hidden />} Make the video
                    </Btn>
                    <p className="text-xs text-muted-foreground">
                      {scenes.length
                        ? `${scenes.length} clips of ${cut} seconds${song ? "" : ". There's no song yet, so it will be silent"}. ${filmTime(maker.media, paceKey(vEngine, w, h, cut), scenes.length) ?? "It shows the time left once the first clips are done"}${maker.media && maker.media !== "old-kit" && maker.media.pace?.[paceKey(vEngine, w, h, cut)] ? " on your card" : ""}.`
                        : "Plan the scenes first."}
                    </p>
                    <FilmPanel film={film} />
                  </>
                )}
                <SongCredit />
              </>
            ) : (
              <>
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
              <label className={label}>
                ComfyUI server address
                <input className={inputCls} value={comfyUrl} onChange={(e) => connectors.setField("comfyui", "baseUrl", e.target.value)} />
              </label>
            {scenes.length === 0 ? (
              <p className="text-xs text-muted-foreground">Plan the scenes first.</p>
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
                    disabled={!!busy || comfy.state !== "online" || !template.trim()}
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
            <details className="rounded border border-border p-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">Join the clips yourself (script)</summary>
              <div className="mt-2 space-y-3">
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
                The script is built from your scenes.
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
              </div>
            </details>
              </>
            )}
          </Stage>
        </div>
      </div>
    </div>
  );
}
