import { useEffect, useState } from "react";
import { Box, Clapperboard, Code2, History, Image as ImageIcon, Loader2, Music2, Trash2, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { MACHINE_LABEL, useDriveLink } from "@/lib/drive-link";
import { creationUrl, type Creation } from "@/lib/gallery";
import { jobPrintFile, jobProject, peerOf, refreshJobs, removeJobs, stopJob, useJobs, type Job, type JobKind, type JobState } from "@/lib/jobs";
import { newChat, openChat, useChats } from "@/lib/chats";
import { openTool } from "@/lib/open-tool";
import { workspace } from "@/lib/workspace";
import { CreationDownload, CreationImage } from "./CreationImage";
import { MediaPlayer, SongCredit } from "./MediaKit";
import { isAudio, isVideo } from "@/lib/media-gen";
import { Btn } from "./ui";

const ICON: Record<JobKind, typeof Box> = { image: ImageIcon, song: Music2, video: Clapperboard, print: Box, build: Code2, other: Zap };
const FILTERS: { id: JobKind | "all"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "image", label: "Pictures" },
  { id: "song", label: "Songs" },
  { id: "video", label: "Videos" },
  { id: "print", label: "3D prints" },
  { id: "build", label: "Websites" },
];
const STATE: Record<JobState, { label: string; cls: string }> = {
  running: { label: "Running", cls: "border-primary/60 text-primary" },
  done: { label: "Done", cls: "border-success/50 text-success" },
  failed: { label: "Failed", cls: "border-destructive/60 text-destructive" },
  stopped: { label: "Stopped", cls: "border-border text-muted-foreground" },
  interrupted: { label: "Cut off", cls: "border-warning/60 text-warning" },
  unknown: { label: "Unknown", cls: "border-border text-muted-foreground" },
};
/** Never crash on a state this page doesn't know (Forge #52). */
const look = (s: string) => STATE[s as JobState] ?? STATE.unknown;

/** "Just now", "12 min ago", "3 h ago", then the date. Pure + tested. */
export function when(ms: number, now = Date.now()): string {
  const min = Math.floor((now - ms) / 60_000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  if (min < 24 * 60) return `${Math.floor(min / 60)} h ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const asCreation = (j: Job, img: Job["files"][number]): Creation => {
  const c: Creation = { id: `${j.id}-${img.filename}`, kind: j.kind === "video" || j.kind === "song" ? j.kind : "image", prompt: j.title, url: "", seed: 0, createdAt: j.created, img };
  return { ...c, url: creationUrl(c) };
};

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function JobRow({ job: j }: { job: Job }) {
  /** The chat it was made in: opens with its photos. */
  const chat = useChats().find((c) => c.id === j.meta.chat);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const Icon = ICON[j.kind] ?? Zap;
  const here = peerOf(j) !== null;
  const owner = MACHINE_LABEL[j.machine];
  const pictures = j.kind === "print" ? [] : j.files.filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f.filename));
  // A film's own file comes first; its clips and first pictures are only parts of it.
  const media = j.state === "running" ? undefined : j.files.find((f) => isAudio(f.filename) || isVideo(f.filename));
  const film = Boolean(media && j.total > 1 && j.state === "done");
  const other = j.kind === "print" || film ? [] : j.files.filter((f) => !pictures.includes(f) && f !== media);
  const act = (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    void fn()
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(null));
  };
  const line =
    j.state === "running"
      ? here
        ? [j.step || "Working", j.total > 1 ? `${j.finished} of ${j.total} done` : ""].filter(Boolean).join(" · ")
        : `It was running when the ${owner} was last seen. It updates when that computer is back on.`
      : j.error || j.meta.reply || "";
  return (
    <li className="og-hairline rounded-xl bg-card/60 p-3">
      <div className="flex items-start gap-3">
        {j.meta.thumb ? (
          <img src={j.meta.thumb} alt="" className="h-10 w-10 shrink-0 rounded-lg bg-background/60 object-contain" />
        ) : (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Icon className="h-5 w-5" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 break-words text-sm font-semibold text-foreground">{j.title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {when(j.created)} · {owner}
          </p>
        </div>
        <span className={cn("flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold", look(j.state).cls)}>
          {j.state === "running" && here && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
          {look(j.state).label}
        </span>
      </div>
      {line && <p className="mt-2 line-clamp-4 break-words text-sm tabular-nums text-muted-foreground">{line}</p>}
      {media && (
        <div className="mt-3">
          <MediaPlayer file={media} title={j.title} />
        </div>
      )}
      {pictures.length > 0 && !film && (
        <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
          {pictures.slice(0, 10).map((f) => {
            const c = asCreation(j, f);
            return (
              <CreationDownload key={c.id} creation={c} className="block aspect-square overflow-hidden rounded-lg">
                <CreationImage creation={c} className="h-full w-full object-cover" />
              </CreationDownload>
            );
          })}
        </div>
      )}
      {other.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {other.slice(0, 10).map((f) => (
            <CreationDownload key={f.filename} creation={asCreation(j, f)} className="rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:border-primary">
              Download {f.filename}
            </CreationDownload>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {j.state === "running" && here && (
          <Btn
            variant="ghost"
            disabled={busy !== null}
            onClick={() =>
              act("stop", async () => {
                if (!(await stopJob(j))) throw new Error(`The ${owner} didn't answer, so it may still be running.`);
              })
            }
          >
            {busy === "stop" ? "Stopping" : "Stop"}
          </Btn>
        )}
        {chat && !j.print && j.state !== "running" && (j.kind === "print" || j.kind === "image" || j.kind === "song" || j.kind === "video") && (
          <Btn
            disabled={busy !== null}
            onClick={() =>
              act("open", async () => {
                await openChat(chat.id);
                openTool(chat.tool);
              })
            }
          >
            {busy === "open" ? "Opening" : "Open the chat"}
          </Btn>
        )}
        {j.print && (here || chat) && (
          <Btn
            disabled={busy !== null}
            onClick={() =>
              act("open", async () => {
                if (chat) await openChat(chat.id);
                else newChat("print3d", { want: { id: j.print, session: j.id } });
                openTool("print3d");
              })
            }
          >
            {busy === "open" ? "Opening" : "Open"}
          </Btn>
        )}
        {j.print && here && (
          <>
            {(["model.3mf", "model.stl"] as const).map((f) => (
              <Btn key={f} variant="ghost" disabled={busy !== null} onClick={() => act(f, async () => save(await jobPrintFile(j, f), `og-print.${f.split(".")[1]}`))}>
                {busy === f ? "Loading" : f === "model.3mf" ? "Save 3MF" : "Save STL"}
              </Btn>
            ))}
          </>
        )}
        {j.kind === "build" && j.meta.reply && here && (
          <Btn
            disabled={busy !== null}
            onClick={() =>
              act("open", async () => {
                const p = await jobProject(j);
                workspace.adopt(p.name, p.files);
                openTool("build");
              })
            }
          >
            {busy === "open" ? "Opening" : "Open in Build"}
          </Btn>
        )}
        {j.state !== "running" && !here && (j.print || j.meta.reply) && <span className="text-xs text-muted-foreground">Turn on the {owner} to open it.</span>}
        {j.state !== "running" && (
          <button
            aria-label={`Take off the list: ${j.title}`}
            title="Take off the list (files stay)"
            disabled={busy !== null}
            onClick={() =>
              act("remove", async () => {
                if (!(await removeJobs([j.id]))) throw new Error("No computer answered, so it's still on the list.");
              })
            }
            className="ml-auto rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

/** Everything the Forge has made or is making, on either computer, from any signed-in device. */
export function JobHistory() {
  const jobs = useJobs();
  const link = useDriveLink();
  const [kind, setKind] = useState<JobKind | "all">("all");
  const [show, setShow] = useState(20);
  useEffect(() => {
    const t = setInterval(() => !document.hidden && void refreshJobs(), 5000);
    void refreshJobs();
    return () => clearInterval(t);
  }, []);
  const shown = jobs.filter((j) => kind === "all" || j.kind === kind);
  const running = shown.filter((j) => j.state === "running");
  const earlier = shown.filter((j) => j.state !== "running");
  const off = !link.peers?.length;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      <p className="text-sm text-muted-foreground">
        Close the studio or change device whenever you like. Renders carry on, and they're here on every device you're signed in on.
      </p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            aria-pressed={kind === f.id}
            onClick={() => (setKind(f.id), setShow(20))}
            className={cn(
              "rounded-full border px-3 py-1.5 text-xs font-semibold transition",
              kind === f.id ? "border-primary bg-primary/20 text-foreground" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      {off && <p className="text-sm text-muted-foreground">Neither computer answers right now. {jobs.length ? "This is the list as this device last saw it." : link.message}</p>}
      {running.length > 0 && (
        <section aria-label="Running now">
          <h3 className="mb-2 text-sm font-semibold text-foreground">Running now</h3>
          <ul className="flex flex-col gap-2">
            {running.map((j) => (
              <JobRow key={j.id} job={j} />
            ))}
          </ul>
        </section>
      )}
      <section aria-label="Earlier">
        <h3 className="mb-2 text-sm font-semibold text-foreground">Earlier</h3>
        {earlier.length ? (
          <ul className="flex flex-col gap-2">
            {earlier.slice(0, show).map((j) => (
              <JobRow key={j.id} job={j} />
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">{kind === "all" ? "Nothing yet. Your next picture, song, video, 3D print or website shows up here." : "None of these yet."}</p>
        )}
        {earlier.length > show && (
          <Btn variant="ghost" className="mt-3" onClick={() => setShow((n) => n + 20)}>
            Show more
          </Btn>
        )}
        {shown.some((j) => j.kind === "song") && <div className="mt-3"><SongCredit /></div>}
      </section>
    </div>
  );
}

/** On Create: what's running, then the latest few. Nothing at all until there's a job. */
export function RecentJobs() {
  const jobs = useJobs();
  const running = jobs.filter((j) => j.state === "running");
  const list = [...running, ...jobs.filter((j) => j.state !== "running")].slice(0, Math.max(3, Math.min(5, running.length)));
  if (!list.length) return null;
  return (
    <section aria-label="Recent jobs">
      <div className="mb-2 flex items-center justify-between">
        <p className="og-eyebrow">Recent jobs</p>
        <button onClick={() => openTool("history")} className="text-xs font-semibold text-primary hover:underline">
          See all
        </button>
      </div>
      <ul className="og-hairline divide-y divide-border/50 rounded-xl bg-card/50">
        {list.map((j) => {
          const Icon = ICON[j.kind] ?? Zap;
          return (
            <li key={j.id}>
              <button onClick={() => openTool("history")} className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition hover:bg-primary/10">
                <Icon className="h-4 w-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{j.title}</span>
                <span className={cn("flex shrink-0 items-center gap-1.5 text-xs", look(j.state).cls.split(" ").pop())}>
                  {j.state === "running" && peerOf(j) && <Loader2 className="h-3 w-3 animate-spin" aria-hidden />}
                  {look(j.state).label}
                </span>
                <span className="hidden w-20 shrink-0 text-right text-xs text-muted-foreground sm:block">{when(j.created)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Top bar: opens the history and counts what's running. */
export function JobsButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  const n = useJobs().filter((j) => j.state === "running").length;
  const label = n ? `Job history, ${n} running` : "Job history";
  return (
    <button
      onClick={onClick}
      aria-label={label}
      aria-pressed={active}
      title={label}
      className={cn("relative hidden items-center gap-1.5 rounded-lg p-2 text-muted-foreground transition hover:bg-accent hover:text-foreground sm:flex", active && "bg-accent text-foreground")}
    >
      <History className="h-5 w-5" aria-hidden />
      {n > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold tabular-nums text-primary-foreground">{n}</span>}
      <span className="hidden text-xs font-semibold lg:inline">Jobs</span>
    </button>
  );
}
