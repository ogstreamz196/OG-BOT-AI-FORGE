import { useEffect, useRef, useState } from "react";
import { Clapperboard, ImagePlus, Loader2, Sparkles, Trash2, X } from "lucide-react";
import { Panel, Btn, inputCls } from "./ui";
import { FilmPanel, MakerNote, MediaPlayer, Pick, sendFile, useFilm, useMaker, useWriter, whyNot } from "./MediaKit";
import { ChatFrame } from "./ChatFrame";
import { chatRef, defineTool, useChatState, type Kept, type LiveChat } from "@/lib/chats";
import { gallery } from "@/lib/gallery";
import { newJobId } from "@/lib/jobs";
import { prepareEngine } from "@/lib/drive-link";
import { randomSeed } from "@/lib/image-gen";
import {
  clipCount, CLIP_SECONDS, clock, DEFAULT_SECONDS, filmBody, filmTime, nearest, paceKey, plainShots, secondsIn, SHAPES, shotsFrom, sizeFor, VIDEO_LENGTHS, writeShots,
  type ClipEngine, type ShapeId,
} from "@/lib/media-gen";
import { cn } from "@/lib/utils";

/**
 * Video Studio (the owner, 2026-12-24: "ability to make video like muvio", "most efficient for 1.5min videos with option for
 * longer"): words or a photo become a video. The models draw 5 seconds at a time; the Pocket 4 makes the parts and joins them.
 */
const KEPT = ["prompt", "seconds", "mode", "shape", "sharp", "engine", "filmId", "film", "made"] as const;
const about = (s: Record<string, unknown>) => {
  const title = String(s["prompt"] ?? "").trim();
  return title || s["photo"] || (s["made"] as unknown[] | undefined)?.length ? { title: title || "Video" } : null;
};
defineTool("video", {
  keys: [...KEPT, "photo"],
  busy: (s) => Boolean(s["busy"]),
  save: async (s, keep) => {
    const a = about(s);
    return a && { ...a, data: { ...Object.fromEntries(KEPT.filter((k) => s[k] !== undefined).map((k) => [k, s[k]])), ...(s["photo"] ? { photo: await keep(s["photo"] as Blob) } : {}) } };
  },
  load: async (d: Record<string, unknown> & { photo?: Kept }, file) => {
    const { photo, ...rest } = d;
    return { ...rest, ...(photo ? { photo: await file(photo).catch(() => null) } : {}) };
  },
});

export const VideoGen = () => <ChatFrame tool="video">{(chat) => <VideoDesk chat={chat} />}</ChatFrame>;

function VideoDesk({ chat }: { chat: LiveChat }) {
  const maker = useMaker();
  const writer = useWriter();
  const said = String(chat.state["prompt"] ?? "");
  const [prompt, setPrompt] = useChatState(chat, "prompt", "");
  const [seconds, setSeconds] = useChatState(chat, "seconds", () => nearest(VIDEO_LENGTHS, secondsIn(said) ?? DEFAULT_SECONDS));
  const [mode, setMode] = useChatState<"shots" | "one">(chat, "mode", "shots");
  const [shape, setShape] = useChatState<ShapeId>(chat, "shape", () => (/\b(tiktok|reels?|shorts|portrait|vertical|9:16)\b/i.test(said) ? "tall" : "wide"));
  const [sharp, setSharp] = useChatState(chat, "sharp", false);
  const [engine, setEngine] = useChatState<ClipEngine>(chat, "engine", "wan22");
  const [photo, setPhoto] = useChatState<Blob | null>(chat, "photo", null);
  const [busy, setBusy] = useChatState<string>(chat, "busy", "");
  const [err, setErr] = useChatState<string | null>(chat, "err", null);
  const abort = chatRef<AbortController | null>(chat, "abort", null);
  const film = useFilm(chat, prompt);
  const pack = engine === "wan22" ? "video" : "sound";
  const why = whyNot(maker, pack);
  const n = clipCount(seconds, CLIP_SECONDS);
  const [w, h] = sizeFor(shape, sharp, engine);
  const time = filmTime(maker.media, paceKey(engine, w, h, CLIP_SECONDS), n);
  const picked = useRef<HTMLInputElement>(null);
  const [thumb, setThumb] = useState("");
  useEffect(() => {
    if (!photo) return setThumb("");
    const u = URL.createObjectURL(photo);
    setThumb(u);
    return () => URL.revokeObjectURL(u);
  }, [photo]);

  const make = async () => {
    if (busy || film.going) return;
    const ac = (abort.current = new AbortController());
    setErr(null);
    setBusy("Getting it ready");
    try {
      if (why || !maker.peer) throw new Error(why ?? "The Pocket 4 isn't answering.");
      const idea = prompt.trim() || "Bring this picture to life with natural movement";
      let shots = mode === "one" || n === 1 ? Array.from({ length: n }, () => ({ prompt: idea })) : plainShots(idea, n);
      if (mode === "shots" && n > 1 && writer.model) {
        setBusy(`Planning ${n} shots`);
        shots = shotsFrom(await writeShots({ baseUrl: writer.url, model: writer.model, idea, n, cut: CLIP_SECONDS, signal: ac.signal, onProgress: (d) => setBusy(`Planning the shots: ${Math.min(d, n)} of ${n}`) }));
      }
      const id = newJobId();
      let file: string | null = null;
      if (photo) {
        setBusy("Sending your photo");
        file = (await sendFile(maker.peer, photo, `og-video-${id.slice(0, 8)}.${photo.type.split("/")[1]?.replace("jpeg", "jpg") || "png"}`)).filename;
      }
      if (ac.signal.aborted) return;
      setBusy("Starting on the Pocket 4");
      prepareEngine("image");
      await film.start(maker.peer, filmBody({ id, title: idea, chat: chat.id, engine, shape, sharp, cut: CLIP_SECONDS, shots, seed: randomSeed() % 2 ** 32, oneShot: mode === "one", photo: file }));
    } catch (e) {
      if (!ac.signal.aborted) setErr(e instanceof Error ? e.message : "That didn't work. Try again.");
    } finally {
      setBusy("");
      abort.current = null;
    }
  };

  // A clear request from Create ("make me a video of…") starts by itself, once.
  const [go, setGo] = useChatState(chat, "go", false);
  const run = useRef(make);
  run.current = make;
  const ready = maker.checking || (maker.peer && !maker.media) || writer.installed === null ? null : !why;
  useEffect(() => {
    if (!go || ready === null || busy) return;
    setGo(false);
    if (ready) setTimeout(() => void run.current(), 0);
    else setErr("Not started yet. Your idea is filled in, so press Make the video when it's ready.");
  }, [go, ready, busy, setGo, setErr]);

  return (
    <div className="grid gap-3 lg:grid-cols-[380px_1fr]">
      <Panel title="Video Studio">
        <div className="space-y-3">
          <label className="block text-xs text-muted-foreground">
            What happens in the video?
            <textarea rows={4} className={cn(inputCls, "mt-1 resize-y leading-relaxed")} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="A red fox runs through deep snow at sunrise, breath in the cold air" />
          </label>
          <div>
            <input ref={picked} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="Start from a photo" tabIndex={-1} onChange={(e) => (setPhoto(e.target.files?.[0] ?? null), (e.target.value = ""))} />
            {photo && thumb ? (
              <div className="flex items-center gap-3">
                <img src={thumb} alt="Your photo" className="h-16 w-16 rounded-lg object-cover" />
                <p className="flex-1 text-xs text-muted-foreground">The video starts from this photo.</p>
                <button aria-label="Remove the photo" onClick={() => setPhoto(null)} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ) : (
              <Btn variant="ghost" onClick={() => picked.current?.click()}>
                <ImagePlus className="mr-1 inline h-4 w-4" aria-hidden /> Start from a photo
              </Btn>
            )}
          </div>
          <Pick label="Length" value={seconds} onPick={setSeconds} options={VIDEO_LENGTHS.map((s) => ({ id: s, label: clock(s) }))} />
          {n > 1 && (
            <Pick
              label="Filmed as" value={mode} onPick={setMode}
              options={[{ id: "shots", label: "Different shots", hint: "A new picture every 5 seconds: stays sharp at any length" }, { id: "one", label: "One long shot", hint: "Each part carries on from the last" }]}
            />
          )}
          {n > 12 && mode === "one" && <p className="text-xs text-muted-foreground">A long single shot slowly drifts away from the first picture. Different shots stay closer to your idea.</p>}
          <Pick label="Shape" value={shape} onPick={setShape} options={SHAPES.map((s) => ({ id: s.id, label: s.label, hint: s.hint }))} />
          <Pick label="Quality" value={sharp ? "sharp" : "fast"} onPick={(v) => setSharp(v === "sharp")} options={[{ id: "fast", label: "Fast" }, { id: "sharp", label: "Sharper, slower" }]} />
          <Pick label="Sound" value={engine} onPick={setEngine} options={[{ id: "wan22", label: "Silent", hint: "Wan 2.2" }, { id: "ltx23", label: "With sound", hint: "LTX-2.3" }]} />
          {engine === "ltx23" && <p className="text-xs text-muted-foreground">Makes its own sound for each clip. It's a very big model, so it may be slow on the Pocket 4.</p>}
          <MakerNote maker={maker} pack={pack} />
          {film.going ? (
            <FilmPanel film={film} />
          ) : busy ? (
            <div role="status" className="flex items-center justify-between gap-2 text-xs text-foreground">
              <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {busy}</span>
              <Btn variant="ghost" onClick={() => abort.current?.abort()}>Stop</Btn>
            </div>
          ) : (
            <>
              <Btn className="w-full" disabled={Boolean(why) || (!prompt.trim() && !photo)} onClick={() => void make()}>
                <Sparkles className="mr-1 inline h-4 w-4" aria-hidden /> Make the video
              </Btn>
              <p className="text-xs text-muted-foreground">
                {n === 1 ? "One clip" : `${n} clips of ${CLIP_SECONDS} seconds`}
                {time ? `, ${time} on your card.` : ". It shows the time left once the first clips are done."}
              </p>
              <FilmPanel film={film} />
            </>
          )}
          {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
        </div>
      </Panel>
      <Panel title="Your videos">
        {film.made.length === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <Clapperboard className="h-8 w-8 opacity-40" aria-hidden />
            <p>Your finished videos play here.</p>
            <p className="text-xs">Say what happens, pick a length, then Make the video.</p>
          </div>
        ) : (
          <ul className="space-y-4">
            {film.made.map((c, i) => (
              <li key={c.id} className="space-y-2">
                {c.img && <MediaPlayer file={c.img} title={c.prompt} auto={i === 0} />}
                <div className="flex items-start justify-between gap-2">
                  <p className="line-clamp-2 text-xs text-muted-foreground">{c.prompt}</p>
                  <button aria-label={`Remove ${c.prompt}`} title="Remove" onClick={() => (gallery.remove(c.id), film.setMade((l) => l.filter((x) => x.id !== c.id)))} className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
