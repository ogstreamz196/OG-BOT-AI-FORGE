import { useEffect, useRef, useState } from "react";
import { Clapperboard, Loader2, Music2, PenLine, Sparkles, Trash2 } from "lucide-react";
import { Panel, Btn, inputCls } from "./ui";
import { RenderPanel } from "./ImageGen";
import { MakerNote, MediaPlayer, newSong, Pick, renderSong, SongCredit, useMaker, useWriter, whyNot, type SongJob } from "./MediaKit";
import { ChatFrame } from "./ChatFrame";
import { chatRef, defineTool, newChat, useChatState, type Kept, type LiveChat } from "@/lib/chats";
import { connectors, useConnectors } from "@/lib/connectors";
import { gallery, type Creation } from "@/lib/gallery";
import { useJobs } from "@/lib/jobs";
import { openTool } from "@/lib/open-tool";
import { useDriveLink } from "@/lib/drive-link";
import type { RenderStatus } from "@/lib/comfy-progress";
import { parseLyrics } from "@/lib/mv-pipeline";
import { streamOllamaAnyModel } from "@/lib/drive-link";
import { clock, DEFAULT_SECONDS, isAudio, nearest, secondsIn, SONG_LENGTHS, songPrompt, songStyle, type OutFile } from "@/lib/media-gen";
import { cn } from "@/lib/utils";

/**
 * Song Studio (the owner, 2026-12-24: "I want full songs like suno"): an idea becomes lyrics, then a whole song with singing
 * and a band, made on the Pocket 4 by ACE Music V1 Flash.
 */
export type Song = Creation & { title?: string; words?: string; sound?: string; seconds?: number };

const KEPT = ["prompt", "style", "seconds", "instrumental", "language", "title", "sound", "lyrics", "songs", "job"] as const;
const about = (s: Record<string, unknown>) => {
  const songs = (s["songs"] ?? []) as Song[];
  const title = String(s["title"] || s["prompt"] || "").trim();
  return title || songs.length || String(s["lyrics"] ?? "").trim() ? { title: title || "Song" } : null;
};
defineTool("music", {
  keys: [...KEPT, "blobs"],
  busy: (s) => Boolean(s["busy"]),
  save: async (s, keep) => {
    const a = about(s);
    if (!a) return null;
    // The songs themselves are saved with the chat, so they play with every computer off.
    const blobs: Record<string, Kept> = {};
    const have = new Set(((s["songs"] ?? []) as Song[]).map((x) => x.id));
    for (const [id, b] of Object.entries((s["blobs"] ?? {}) as Record<string, Blob>)) if (have.has(id)) blobs[id] = await keep(b);
    return { ...a, data: { ...Object.fromEntries(KEPT.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])), blobs } };
  },
  load: async (d: Record<string, unknown> & { blobs?: Record<string, Kept> }, file) => {
    const { blobs, tracks: _old, ...rest } = d;
    const got: Record<string, Blob> = {};
    for (const [id, k] of Object.entries(blobs ?? {})) {
      try {
        got[id] = await file(k);
      } catch {
        // not on this device yet: it loads from the computer
      }
    }
    return { ...rest, blobs: got };
  },
});

const STYLES = ["Pop", "Afrobeats", "UK drill", "Hip-hop", "R&B", "House", "Drum and bass", "Synthwave", "Rock", "Reggae", "Lofi", "Orchestral"];
const LANGUAGES = ["English", "Spanish", "French", "German", "Italian", "Portuguese", "Hindi", "Urdu", "Punjabi", "Bengali", "Arabic", "Turkish", "Polish", "Japanese", "Korean", "Chinese"];

export const Music = () => <ChatFrame tool="music">{(chat) => <SongDesk chat={chat} />}</ChatFrame>;

function SongDesk({ chat }: { chat: LiveChat }) {
  useConnectors();
  const drive = useDriveLink();
  const maker = useMaker();
  const writer = useWriter();
  const comfyUrl = connectors.configOf("comfyui")["baseUrl"]?.trim() || "http://127.0.0.1:8188";
  const [prompt, setPrompt] = useChatState(chat, "prompt", "");
  const [style, setStyle] = useChatState(chat, "style", "Pop");
  const [seconds, setSeconds] = useChatState(chat, "seconds", () => nearest(SONG_LENGTHS, secondsIn(String(chat.state["prompt"] ?? "")) ?? DEFAULT_SECONDS));
  const [instrumental, setInstrumental] = useChatState(chat, "instrumental", () => /\binstrumental|no vocals|without (?:vocals|singing)|\bbeat\b/i.test(String(chat.state["prompt"] ?? "")));
  const [language, setLanguage] = useChatState(chat, "language", "English");
  const [title, setTitle] = useChatState(chat, "title", "");
  const [sound, setSound] = useChatState(chat, "sound", "");
  const [lyrics, setLyrics] = useChatState(chat, "lyrics", "");
  const [songs, setSongs] = useChatState<Song[]>(chat, "songs", []);
  const [blobs, setBlobs] = useChatState<Record<string, Blob>>(chat, "blobs", {});
  const [job, setJob] = useChatState<SongJob | null>(chat, "job", null);
  const [busy, setBusy] = useChatState<"" | "words" | "song">(chat, "busy", "");
  const [err, setErr] = useChatState<string | null>(chat, "err", null);
  const [render, setRender] = useChatState<RenderStatus | null>(chat, "render", null);
  const [elapsed, setElapsed] = useState(0);
  const abort = chatRef<AbortController | null>(chat, "abort", null);
  const why = whyNot(maker, "song");

  const keep = (files: OutFile[], j: NonNullable<typeof job>) => {
    const made = gallery.add(files.filter((f) => isAudio(f.filename)).map((img) => ({ kind: "song" as const, url: "", img, prompt: j.title, seed: j.seed })));
    setSongs((s) => [...made.map((c) => ({ ...c, title: j.title, words: j.words, sound: j.sound })), ...s].slice(0, 50));
    return made.length;
  };
  // A song that finished after this page was closed joins the chat.
  const ended = useJobs().find((j) => j.id === job?.id && j.state !== "running");
  useEffect(() => {
    if (!ended || !job || abort.current) return;
    setJob(null);
    if (!keep(ended.files, job) && ended.error) setErr(ended.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended?.id]);
  useEffect(() => {
    if (!busy) return;
    const t0 = Date.now();
    setElapsed(0);
    const t = setInterval(() => setElapsed((Date.now() - t0) / 1000), 500);
    return () => clearInterval(t);
  }, [busy]);

  type Words = { title: string; sound: string; lyrics: string };
  const write = async (signal: AbortSignal): Promise<Words> => {
    if (!writer.model) throw new Error("The writing model isn't answering. Write the lyrics yourself below, or pick Instrumental.");
    let raw = "";
    const text = await streamOllamaAnyModel({
      baseUrl: writer.url, model: writer.model, signal, temperature: 0.85,
      messages: [{ role: "user", content: songPrompt({ idea: prompt.trim() || "a feel-good song", style, language, seconds }) }],
      onToken: (t) => {
        raw += t;
        const now = parseLyrics(raw);
        if (/^\s*LYRICS:/im.test(raw)) setLyrics(now.lyrics);
      },
    });
    const w = parseLyrics(text);
    if (!w.lyrics) throw new Error("No lyrics came back. Try again.");
    setTitle(w.title);
    setSound(w.styleTags);
    setLyrics(w.lyrics);
    return { title: w.title, sound: w.styleTags, lyrics: w.lyrics };
  };

  const run = async (what: "words" | "song", fn: (ac: AbortController) => Promise<void>) => {
    if (busy) return;
    const ac = (abort.current = new AbortController());
    setBusy(what);
    setErr(null);
    try {
      await fn(ac);
    } catch (e) {
      if (!ac.signal.aborted) setErr(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy("");
      setRender(null);
      abort.current = null;
    }
  };

  const makeSong = () =>
    run("song", async (ac) => {
      if (why || !maker.peer) throw new Error(why ?? "The Pocket 4 isn't answering.");
      let w: Words = { title, sound, lyrics };
      if (!instrumental && !lyrics.trim()) {
        setRender({ phase: "prompt", text: "Writing the lyrics", elapsedMs: 0 });
        w = await write(ac.signal);
      }
      const j = newSong({
        title: w.title.trim() || prompt.trim().slice(0, 80) || `${style} song`,
        words: instrumental ? "" : w.lyrics,
        sound: songStyle({ style: `${style}${prompt.trim() && !w.sound ? `, ${prompt.trim()}` : ""}`, written: w.sound, language, instrumental }),
        seconds,
      });
      const files = await renderSong(j, {
        peer: maker.peer, comfyUrl, chat: chat.id, signal: ac.signal, onStatus: setRender, onStart: () => setJob(j),
        driveBase: drive.mode === "local" || drive.mode === "remote" ? drive.base : null,
      }).finally(() => setJob(null));
      if (files.length) keep(files, j);
    });

  // A clear request from Create ("make me a song about…") starts by itself, once.
  const [go, setGo] = useChatState(chat, "go", false);
  const runRef = useRef(makeSong);
  runRef.current = makeSong;
  const ready = maker.checking || (maker.peer && !maker.media) || writer.installed === null ? null : !why;
  useEffect(() => {
    if (!go || ready === null || busy) return;
    setGo(false);
    if (ready) setTimeout(() => void runRef.current(), 0);
    else setErr("Not started yet. Your idea is filled in, so press Make the song when it's ready.");
  }, [go, ready, busy, setGo, setErr]);

  return (
    <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
      <Panel title="Song Studio">
        <div className="space-y-3">
          <label className="block text-xs text-muted-foreground">
            What's the song about?
            <textarea rows={3} className={cn(inputCls, "mt-1 resize-y leading-relaxed")} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="A summer night driving home with your best friends" />
          </label>
          <label className="block text-xs text-muted-foreground">
            Style
            <input className={cn(inputCls, "mt-1")} value={style} onChange={(e) => setStyle(e.target.value)} list="og-song-styles" />
            <datalist id="og-song-styles">{STYLES.map((s) => <option key={s} value={s} />)}</datalist>
          </label>
          <Pick label="Length" value={seconds} onPick={setSeconds} options={SONG_LENGTHS.map((s) => ({ id: s, label: clock(s) }))} />
          <Pick label="Singing" value={instrumental ? "no" : "yes"} onPick={(v) => setInstrumental(v === "no")} options={[{ id: "yes", label: "With vocals" }, { id: "no", label: "Instrumental" }]} />
          {!instrumental && (
            <>
              <label className="block text-xs text-muted-foreground">
                Language
                <select className={cn(inputCls, "mt-1")} value={language} onChange={(e) => setLanguage(e.target.value)}>
                  {LANGUAGES.map((l) => <option key={l}>{l}</option>)}
                </select>
              </label>
              <label className="block text-xs text-muted-foreground">
                Song title
                <input className={cn(inputCls, "mt-1")} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="OG BOT names it" />
              </label>
              <div>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <label htmlFor="og-song-lyrics" className="text-xs text-muted-foreground">Lyrics</label>
                  <Btn variant="ghost" disabled={Boolean(busy) || !writer.model} onClick={() => void run("words", async (ac) => void (await write(ac.signal)))}>
                    {busy === "words" ? <Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden /> : <PenLine className="mr-1 inline h-3 w-3" aria-hidden />}
                    {lyrics.trim() ? "Write new ones" : "Write them for me"}
                  </Btn>
                </div>
                <textarea
                  id="og-song-lyrics"
                  rows={9}
                  maxLength={4000}
                  className={cn(inputCls, "resize-y leading-relaxed")}
                  value={lyrics}
                  onChange={(e) => setLyrics(e.target.value)}
                  placeholder={"Leave empty and OG BOT writes them.\n\nOr write your own:\n[Verse]\n…\n[Chorus]\n…"}
                />
              </div>
            </>
          )}
          <label className="block text-xs text-muted-foreground">
            The sound, in detail
            <textarea rows={2} className={cn(inputCls, "mt-1 resize-y")} value={sound} onChange={(e) => setSound(e.target.value)} placeholder="Empty: OG BOT decides. Or: 118 BPM, warm female lead, punchy drums, bright synths" />
          </label>
          <MakerNote maker={maker} pack="song" />
          {busy === "song" ? (
            <RenderPanel status={render} elapsed={elapsed} onStop={() => abort.current?.abort()} />
          ) : (
            <Btn className="w-full" disabled={Boolean(why) || Boolean(busy) || (instrumental && !prompt.trim() && !style.trim())} onClick={() => void makeSong()}>
              <Sparkles className="mr-1 inline h-4 w-4" aria-hidden /> Make the song
            </Btn>
          )}
          {job && !busy && <p role="status" className="text-xs text-muted-foreground">“{job.title}” is still being made on the Pocket 4. It shows up here when it's done.</p>}
          {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
          <SongCredit />
        </div>
      </Panel>

      <Panel title="Your songs">
        {songs.length === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <Music2 className="h-8 w-8 opacity-40" aria-hidden />
            <p>Your finished songs play here.</p>
            <p className="text-xs">Say what it's about, pick a style, then Make the song.</p>
          </div>
        ) : (
          <ul className="space-y-3">
            {songs.map((s, i) => (
              <li key={s.id} className="og-hairline space-y-2 rounded-xl bg-card/60 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-foreground">{s.title || s.prompt}</p>
                    {s.seconds ? <p className="text-xs text-muted-foreground">{clock(s.seconds)}</p> : null}
                  </div>
                  <button aria-label={`Remove ${s.title || s.prompt}`} title="Remove" onClick={() => (gallery.remove(s.id), setSongs((l) => l.filter((x) => x.id !== s.id)))} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </div>
                {s.img && (
                  <MediaPlayer
                    file={s.img} title={s.title || s.prompt} kept={blobs[s.id] ?? null} auto={i === 0}
                    onLoaded={(b) => b.size < 40_000_000 && setBlobs((m) => ({ ...m, [s.id]: b }))}
                    onLength={(n) => s.seconds !== n && setSongs((l) => l.map((x) => (x.id === s.id ? { ...x, seconds: n } : x)))}
                  />
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Btn
                    variant="ghost"
                    onClick={() => {
                      newChat("musicvideo", { themes: s.prompt, songTitle: s.title || s.prompt, raw: s.words ?? "", genre: style, duration: Math.round(s.seconds ?? seconds), song: s.img, songLength: s.seconds ?? null, step: "B" });
                      openTool("musicvideo");
                    }}
                  >
                    <Clapperboard className="mr-1 inline h-3 w-3" aria-hidden /> Make its music video
                  </Btn>
                </div>
                {s.words && (
                  <details className="text-xs text-muted-foreground">
                    <summary className="cursor-pointer py-2">Lyrics</summary>
                    <p className="whitespace-pre-wrap text-foreground">{s.words}</p>
                  </details>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
