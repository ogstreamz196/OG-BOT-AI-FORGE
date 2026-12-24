import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Loader2, Play } from "lucide-react";
import { peerFetch, prepareEngine, setGpuBusy, useDriveLink, type Peer } from "@/lib/drive-link";
import { connectors, useConnectors } from "@/lib/connectors";
import { gallery, type Creation } from "@/lib/gallery";
import { newJobId, refreshJobs } from "@/lib/jobs";
import { queueComfy, randomSeed } from "@/lib/image-gen";
import { watchRender, type RenderStatus } from "@/lib/comfy-progress";
import { usage } from "@/lib/usage";
import { useChatState, type LiveChat } from "@/lib/chats";
import { pickModel } from "@/lib/orchestrator";
import { listOllama, LYRIC_ENGINES, OLLAMA_URL, sameTag } from "@/lib/mv-pipeline";
import {
  filmState, songGraph, songNodeReady, getPack, isAudio, isVideo, loadMedia, makerOf, mediaStatus, packNote, startFilm,
  type FilmBody, type FilmState, type MediaStatus, type OutFile, type PackId,
} from "@/lib/media-gen";
import { cn } from "@/lib/utils";
import { Btn } from "./ui";

/** Shared by Song Studio, Video Studio and Music Video: the models' state, the running film, and the player. */

export type Maker = { peer: Peer | null; checking: boolean; media: MediaStatus | null | "old-kit"; get: (p: PackId) => Promise<void> };

/** The computer that makes songs and videos (the Pocket 4 with the RTX 5080 docked) and which models it has. */
export function useMaker(): Maker {
  const link = useDriveLink();
  const peer = makerOf(link.peers);
  const base = peer?.base ?? null;
  const at = useRef(peer);
  at.current = peer;
  const [media, setMedia] = useState<Maker["media"]>(null);
  useEffect(() => {
    setMedia(null);
    if (!base) return;
    let live = true;
    const look = () =>
      at.current &&
      void mediaStatus(at.current)
        .then((m) => live && setMedia(m))
        .catch((e: Error) => live && e.message === "old-kit" && setMedia("old-kit"));
    look();
    const t = setInterval(() => !document.hidden && look(), 10_000);
    return () => ((live = false), clearInterval(t));
  }, [base]);
  const get = useCallback(async (p: PackId) => {
    if (at.current) setMedia(await getPack(at.current, p));
  }, []);
  return { peer, checking: link.mode === "checking", media, get };
}

/** What's in the way of making something, in plain words, or null when it can start. */
export function whyNot(m: Maker, pack: PackId): string | null {
  if (m.checking) return "Looking for your computers.";
  if (!m.peer) return "This needs the Pocket 4 docked to the RTX 5080. You can still write, and play what's already made.";
  return packNote(m.media, pack);
}

export function MakerNote({ maker, pack }: { maker: Maker; pack: PackId }) {
  const [error, setError] = useState("");
  const note = whyNot(maker, pack);
  if (!note) return null;
  const offer = maker.media && maker.media !== "old-kit" && maker.media.comfy && !maker.media.packs[pack].wanted;
  return (
    <div role="status" className="space-y-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-foreground">
      <p>{note}</p>
      {offer && (
        <Btn variant="ghost" onClick={() => void maker.get(pack).catch((e: Error) => setError(e.message))}>
          <Download className="mr-1 inline h-3 w-3" aria-hidden /> Download them
        </Btn>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

/** The local writing model: its address and the best one installed. */
export function useWriter() {
  useConnectors();
  const link = useDriveLink();
  const url = connectors.configOf("ollama")["baseUrl"]?.trim() || OLLAMA_URL;
  const [installed, setInstalled] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    const look = () => void listOllama(url, AbortSignal.timeout(8000)).then((m) => live && setInstalled(m)).catch(() => live && setInstalled((was) => (was?.length ? was : [])));
    look();
    const t = setInterval(() => !document.hidden && look(), 30_000);
    return () => ((live = false), clearInterval(t));
  }, [url, link.base]);
  const best = LYRIC_ENGINES.find((e) => installed?.some((i) => sameTag(i, e.tag)))?.tag ?? (installed?.length ? pickModel("flagship", installed) : null);
  return { url, model: best, installed };
}

export type SongJob = { id: string; title: string; words: string; sound: string; seconds: number; seed: number };
export const newSong = (o: Omit<SongJob, "id" | "seed">): SongJob => ({ ...o, id: newJobId(), seed: randomSeed() });

/** Make one song on the Pocket 4 and wait for it. An empty list when it was stopped. */
export async function renderSong(j: SongJob, o: {
  peer: Peer; comfyUrl: string; chat: string; signal: AbortSignal; driveBase: string | null; onStatus: (s: RenderStatus) => void; onStart: () => void;
}): Promise<OutFile[]> {
  if (!(await songNodeReady(o.peer).catch(() => true))) throw new Error("ComfyUI on the Pocket 4 is too old for the song model. Tell Claude: it needs a newer version.");
  prepareEngine("image");
  const graph = songGraph({ style: j.sound, lyrics: j.words, seconds: j.seconds, seed: j.seed });
  const q = await queueComfy(o.comfyUrl, graph, { id: j.id, kind: "song", title: j.title, chat: o.chat });
  if (!q.ok || !q.promptId) throw new Error(q.message || "ComfyUI didn't take the song.");
  o.onStart();
  setGpuBusy(true);
  const res = await watchRender(o.comfyUrl, q.promptId, { graph, signal: o.signal, onStatus: o.onStatus, driveBase: o.driveBase }).finally(() => setGpuBusy(false));
  if (res.cancelled) return [];
  if (res.error) throw new Error(res.error);
  const files = res.images.filter((f) => isAudio(f.filename));
  if (!files.length) throw new Error("The song finished but no sound file came back. Try again.");
  usage.record("music");
  return files;
}

/** Put a photo or a song from this device where ComfyUI can use it. */
export async function sendFile(peer: Peer, b: Blob, name: string): Promise<OutFile> {
  const form = new FormData();
  form.append("image", b, name);
  form.append("overwrite", "true");
  const r = await peerFetch(peer, "/comfy/upload/image", { method: "POST", body: form });
  if (!r.ok) throw new Error(`The Pocket 4 didn't take the file (error ${r.status}).`);
  const d = (await r.json()) as { name: string; subfolder?: string };
  return { filename: d.name, subfolder: d.subfolder ?? "", type: "input" };
}

/** The film this chat is making. It lives on the Pocket 4, so closing the page or changing device loses nothing. */
export function useFilm(chat: LiveChat, title: string) {
  const link = useDriveLink();
  const [filmId, setFilmId] = useChatState<string | null>(chat, "filmId", null);
  const [film, setFilm] = useChatState<FilmState | null>(chat, "film", null);
  const [made, setMade] = useChatState<Creation[]>(chat, "made", []);
  const [away, setAway] = useState(false);
  const peers = useRef(link.peers);
  peers.current = link.peers;
  const going = Boolean(filmId) && (!film || film.id !== filmId || film.state === "running");
  useEffect(() => {
    if (!filmId || !going) return;
    let live = true;
    const look = async () => {
      for (const p of [...(peers.current ?? [])].sort((a, b) => Number(b.id === "pocket") - Number(a.id === "pocket"))) {
        const f = await filmState(p, filmId).catch(() => null);
        if (!live) return;
        if (!f) continue;
        setAway(false);
        setFilm(f);
        if (f.state === "done" && f.file) {
          const [c] = gallery.add([{ kind: "video", url: "", img: f.file, prompt: title || "Video", seed: 0 }]);
          setMade((m) => (c && !m.some((x) => x.img?.filename === c.img?.filename) ? [c, ...m] : m));
        }
        return;
      }
      setAway(true);
    };
    void look();
    const t = setInterval(() => void look(), 4000);
    return () => ((live = false), clearInterval(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filmId, going]);
  const start = async (peer: Peer, body: FilmBody) => {
    await startFilm(peer, body);
    setFilm(null);
    setFilmId(body.id);
    void refreshJobs();
  };
  const stop = async () => {
    if (!filmId) return;
    for (const p of peers.current ?? [])
      await peerFetch(p, "/og/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stop: filmId }) }).catch(() => null);
  };
  return { filmId, film, going, away, made, setMade, start, stop };
}
export type Film = ReturnType<typeof useFilm>;

/** How the running film is getting on, and what went wrong with the last one. */
export function FilmPanel({ film: f }: { film: Film }) {
  const [stopping, setStopping] = useState(false);
  useEffect(() => setStopping(false), [f.filmId]);
  if (!f.filmId) return null;
  const s = f.film;
  if (!f.going)
    return s && (s.state === "failed" || s.state === "stopped" || s.notes?.length) ? (
      <p role={s.state === "failed" ? "alert" : "status"} className={cn("text-xs", s.state === "failed" ? "text-destructive" : "text-muted-foreground")}>
        {s.state === "failed" ? `The video wasn't made: ${s.error}` : s.state === "stopped" ? "Stopped." : s.notes.join(" ")}
      </p>
    ) : null;
  const all = s?.scenes.length ?? 0;
  const clips = s?.scenes.filter((x) => x.clip).length ?? 0;
  return (
    <div className="og-hairline space-y-2 rounded-xl bg-card/60 p-3" role="status">
      <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Clips made" aria-valuemin={0} aria-valuemax={all || 1} aria-valuenow={clips}>
        <div className="og-gradient h-full transition-all duration-500" style={{ width: `${all ? Math.max(3, (clips / all) * 100) : 3}%` }} />
      </div>
      <p className="text-xs text-foreground">{f.away ? "The Pocket 4 isn't answering. It carries on once it's back." : s?.step || "Starting on the Pocket 4"}</p>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">You can close this. It carries on by itself, and Job history has it too.</p>
        <Btn variant="ghost" disabled={stopping} onClick={() => (setStopping(true), void f.stop())}>
          {stopping ? "Stopping" : "Stop"}
        </Btn>
      </div>
    </div>
  );
}

/**
 * Plays a finished song or video from whichever computer has it (signed in), also with the RTX 5080 away.
 * `kept`: the song itself, when the chat holds a copy. Videos load when asked, they're big.
 */
export function MediaPlayer({ file, title, kept, auto, onLength, onLoaded }: {
  file: OutFile; title: string; kept?: Blob | null; auto?: boolean; onLength?: (s: number) => void; onLoaded?: (b: Blob) => void;
}) {
  const sound = isAudio(file.filename);
  const [want, setWant] = useState(Boolean(auto) || Boolean(kept));
  const [src, setSrc] = useState<string | null>(null);
  const [error, setError] = useState("");
  const loaded = useRef(onLoaded);
  loaded.current = onLoaded;
  const copy = useRef(kept);
  copy.current = kept;
  useEffect(() => {
    if (!want) return;
    let live = true;
    let url = "";
    setError("");
    const own = copy.current;
    void (own ? Promise.resolve(own) : loadMedia(file))
      .then((b) => {
        if (!live) return;
        setSrc((url = URL.createObjectURL(b)));
        if (!own) loaded.current?.(b);
      })
      .catch((e: Error) => live && (setError(e.message), setWant(false)));
    return () => {
      live = false;
      if (url) setTimeout(() => URL.revokeObjectURL(url), 60_000);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, file.filename, file.subfolder]);
  const name = `${title.replace(/[^\p{L}\p{N} _-]/gu, "").trim().slice(0, 60) || "og-bot"}.${file.filename.split(".").pop()}`;
  if (!src)
    return (
      <div className={cn("flex w-full flex-col items-center justify-center gap-2 rounded-lg bg-muted/30 p-3 text-center text-xs text-muted-foreground", !sound && "aspect-video")}>
        {want ? (
          <span className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading {title}</span>
        ) : (
          <Btn variant="ghost" onClick={() => setWant(true)} aria-label={`Load ${title}`}>
            <Play className="mr-1 inline h-4 w-4" aria-hidden /> {error ? "Try again" : sound ? "Load the song" : "Load the video"}
          </Btn>
        )}
        {error && <span role="alert">{error}</span>}
      </div>
    );
  return (
    <div className="space-y-2">
      {sound ? (
        <audio controls src={src} className="w-full" aria-label={title} onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && onLength?.(e.currentTarget.duration)} />
      ) : isVideo(file.filename) ? (
        <video controls playsInline src={src} className="max-h-[70vh] w-full rounded-lg bg-black" aria-label={title} />
      ) : (
        <img src={src} alt={title} className="w-full rounded-lg" />
      )}
      <a href={src} download={name} className="inline-flex min-h-11 items-center gap-1 text-xs font-semibold text-primary hover:underline">
        <Download className="h-3.5 w-3.5" aria-hidden /> Save {sound ? "the song" : "the video"}
      </a>
    </div>
  );
}

/** Buttons that pick one of a few things. */
export function Pick<T extends string | number>({ label, value, options, onPick, disabled }: { label: string; value: T; options: { id: T; label: string; hint?: string }[]; onPick: (v: T) => void; disabled?: boolean }) {
  return (
    <div>
      <p className="mb-1 text-xs text-muted-foreground">{label}</p>
      <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={String(o.id)}
            type="button"
            aria-pressed={value === o.id}
            disabled={disabled}
            title={o.hint}
            onClick={() => onPick(o.id)}
            className={cn(
              "min-h-11 rounded-lg border px-3 py-1.5 text-xs transition disabled:opacity-50",
              value === o.id ? "border-primary bg-primary/15 font-semibold text-foreground" : "border-border bg-card text-muted-foreground hover:border-primary hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The song model's licence asks for this link wherever its music is made or played. */
export const SongCredit = () => (
  <p className="text-xs text-muted-foreground">
    Music made with{" "}
    <a href="https://acemusic.ai" target="_blank" rel="noreferrer" className="font-semibold text-primary underline">
      ACE Music
    </a>
  </p>
);
