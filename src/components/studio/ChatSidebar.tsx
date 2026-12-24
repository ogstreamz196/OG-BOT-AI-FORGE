import { useEffect, useRef, useState } from "react";
import { Box, Clapperboard, Code2, Film, Image as ImageIcon, Loader2, MessageSquare, Music2, Pencil, Plus, Search, Terminal, Trash2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { openTool } from "@/lib/open-tool";
import { deleteChat, newChat, openChat, openIds, renameChat, screens as loaders, syncChats, useChatProblem, useChats, type ChatItem, type ChatTool } from "@/lib/chats";
import { workspace } from "@/lib/workspace";

const TOOLS: Record<ChatTool, { label: string; icon: typeof Box }> = {
  chat: { label: "Chat", icon: MessageSquare },
  image: { label: "Picture", icon: ImageIcon },
  print3d: { label: "3D print", icon: Box },
  build: { label: "Website", icon: Code2 },
  musicvideo: { label: "Music video", icon: Clapperboard },
  video: { label: "Video", icon: Film },
  music: { label: "Song", icon: Music2 },
  dev: { label: "Code", icon: Terminal },
};
Object.assign(loaders, {
  chat: () => import("./CreateChat"),
  image: () => import("./ImageGen"),
  print3d: () => import("./Print3D"),
  build: () => import("./Chat"),
  musicvideo: () => import("./MusicVideo"),
  video: () => import("./VideoGen"),
  music: () => import("./Music"),
  dev: () => import("./DevWorkbench"),
});

/** Today, Yesterday, This week, This month, then the month. Pure + tested. */
export function dayGroup(ms: number, now = new Date()): string {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const day = 86_400_000;
  if (ms >= midnight) return "Today";
  if (ms >= midnight - day) return "Yesterday";
  if (ms >= midnight - 6 * day) return "Previous 7 days";
  if (ms >= midnight - 29 * day) return "Previous 30 days";
  return new Date(ms).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function Row({ chat: c, current, onOpened }: { chat: ChatItem; current: boolean; onOpened: () => void }) {
  const [mode, setMode] = useState<"" | "opening" | "rename" | "delete">("");
  const [name, setName] = useState(c.title);
  const [error, setError] = useState("");
  const { icon: Icon, label } = TOOLS[c.tool];
  const act = (job: Promise<unknown>) => job.catch((e: Error) => setError(e.message)).finally(() => setMode(""));
  if (mode === "rename")
    return (
      <form className="flex gap-1 px-1 py-1" onSubmit={(e) => (e.preventDefault(), void act(renameChat(c.id, name)))}>
        <input autoFocus aria-label="Chat name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setMode(""))} className="min-h-10 min-w-0 flex-1 rounded-lg border border-primary bg-background px-2 text-sm text-foreground outline-none" />
        <button type="submit" className="min-h-10 rounded-lg px-2 text-sm font-semibold text-primary">
          Save
        </button>
      </form>
    );
  if (mode === "delete")
    return (
      <div role="alertdialog" aria-label={`Delete ${c.title}`} className="rounded-lg border border-destructive/50 p-2 text-sm text-foreground">
        <p>Delete this chat on every device? Finished pictures and models stay.</p>
        <div className="mt-2 flex gap-2">
          <button autoFocus onClick={() => void act(deleteChat(c.id))} className="min-h-10 rounded-lg bg-destructive px-3 font-semibold text-destructive-foreground">
            Delete
          </button>
          <button onClick={() => setMode("")} className="min-h-10 rounded-lg px-3 text-muted-foreground hover:text-foreground">
            Keep
          </button>
        </div>
      </div>
    );
  return (
    <div className={cn("group flex items-center rounded-lg transition hover:bg-accent focus-within:bg-accent", current && "bg-primary/15")}>
      <button
        aria-current={current || undefined}
        disabled={mode === "opening"}
        title={c.title}
        onClick={() => {
          setMode("opening");
          setError("");
          void act(openChat(c.id).then((x) => (openTool(x.tool), onOpened())));
        }}
        className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 px-2 py-1.5 text-left"
      >
        {c.thumb ? (
          <img src={c.thumb} alt="" className="h-8 w-8 shrink-0 rounded-md bg-background/60 object-contain" />
        ) : (
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-primary/15 text-primary">
            <Icon className="h-4 w-4" aria-hidden />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-foreground">{c.title}</span>
          <span className={cn("block text-xs", error ? "text-destructive" : "truncate text-muted-foreground")}>{error || label}</span>
        </span>
        {mode === "opening" && <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-label="Opening" />}
      </button>
      {(
        [
          ["Rename", Pencil, () => (setName(c.title), setMode("rename"))],
          ["Delete", Trash2, () => setMode("delete")],
        ] as const
      ).map(([what, I, go]) => (
        <button key={what} aria-label={`${what}: ${c.title}`} title={what} onClick={go} className="flex h-10 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition hover:text-foreground lg:opacity-0 lg:focus-visible:opacity-100 lg:group-hover:opacity-100">
          <I className="h-4 w-4" aria-hidden />
        </button>
      ))}
    </div>
  );
}

/** Every chat with every tool, newest first. Beside the work on a wide screen, over it on a phone. */
export function ChatSidebar({ dev, showing, onClose }: { dev: boolean; /** The tool on screen: its chat is highlighted. */ showing?: string | null; onClose: () => void }) {
  const chats = useChats().filter((c) => c.tool in TOOLS && (dev || c.tool !== "dev"));
  const problem = useChatProblem();
  const [find, setFind] = useState("");
  const [tool, setTool] = useState<ChatTool | "all">("all");
  const [picking, setPicking] = useState(false);
  const [show, setShow] = useState(60);
  const box = useRef<HTMLElement>(null);
  const small = () => window.matchMedia("(max-width: 1023px)").matches;
  useEffect(() => {
    void syncChats();
    if (small()) box.current?.focus();
    const t = setInterval(() => !document.hidden && void syncChats(), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && small()) (e.stopImmediatePropagation(), onClose());
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const done = () => small() && onClose();
  const q = find.trim().toLowerCase();
  const kinds = [...new Set(chats.map((c) => c.tool))];
  const only = tool !== "all" && kinds.includes(tool) ? tool : "all";
  const shown = chats.filter((c) => (only === "all" || c.tool === only) && (!q || `${c.title} ${c.tag} ${TOOLS[c.tool].label}`.toLowerCase().includes(q)));
  const open = openIds();
  const begin = (t: ChatTool) => {
    newChat(t, t === "build" ? { project: workspace.get().project } : {});
    openTool(t);
    setPicking(false);
    done();
  };
  let group = "";
  return (
    <>
      <div className="fixed inset-0 z-50 bg-black/60 lg:hidden" onClick={onClose} aria-hidden />
      <aside ref={box} tabIndex={-1} aria-label="Chats" className="fixed inset-y-0 left-0 z-50 flex w-[min(20rem,88vw)] flex-col border-r border-border bg-background outline-none lg:bg-card lg:static lg:z-30 lg:w-72 lg:shrink-0">
        <div className="flex items-center gap-2 p-3">
          <button aria-expanded={picking} onClick={() => setPicking((p) => !p)} className="og-gradient flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-semibold text-primary-foreground">
            <Plus className="h-4 w-4" aria-hidden /> New chat
          </button>
          <button aria-label="Close chats" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-accent hover:text-foreground">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
        {picking && (
          <div className="grid grid-cols-2 gap-2 px-3 pb-3">
            {(Object.keys(TOOLS) as ChatTool[]).filter((t) => dev || t !== "dev").map((t) => {
              const { icon: I, label } = TOOLS[t];
              return (
                <button key={t} onClick={() => begin(t)} className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-left text-sm text-foreground transition hover:border-primary">
                  <I className="h-4 w-4 shrink-0 text-primary" aria-hidden /> {label}
                </button>
              );
            })}
          </div>
        )}
        {chats.length > 5 && (
          <label className="mx-3 mb-2 flex items-center gap-2 rounded-lg border border-border bg-background/60 px-3 focus-within:border-primary">
            <Search className="h-4 w-4 text-muted-foreground" aria-hidden />
            <input type="search" aria-label="Search chats" placeholder="Search chats" value={find} onChange={(e) => (setFind(e.target.value), setShow(60))} className="min-h-10 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none" />
          </label>
        )}
        {kinds.length > 1 && (
          <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5 px-3 pb-2">
            {(["all", ...kinds] as const).map((t) => (
              <button key={t} aria-pressed={only === t} onClick={() => (setTool(t), setShow(60))} className={cn("min-h-8 rounded-full border px-2.5 text-xs font-semibold", only === t ? "border-primary bg-primary/20 text-foreground" : "border-border text-muted-foreground hover:text-foreground")}>
                {t === "all" ? "All" : TOOLS[t].label}
              </button>
            ))}
          </div>
        )}
        {problem && <p role="alert" className="px-3 pb-2 text-sm text-destructive">{problem}</p>}
        <nav aria-label="Earlier chats" className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {shown.slice(0, show).map((c) => {
            const g = dayGroup(c.updated);
            const head = g !== group && <h3 className="px-2 pb-1 pt-4 text-xs font-semibold text-muted-foreground first:pt-1">{g}</h3>;
            group = g;
            return (
              <div key={c.id}>
                {head}
                <Row chat={c} current={c.tool === showing && open.includes(c.id)} onOpened={done} />
              </div>
            );
          })}
          {shown.length > show && (
            <button onClick={() => setShow((n) => n + 60)} className="mt-2 min-h-10 w-full rounded-lg text-sm font-semibold text-primary">
              Show more
            </button>
          )}
          {!shown.length && <p className="px-2 pt-4 text-sm text-muted-foreground">{chats.length ? "No chat matches." : "Your chats with every tool are kept here, photos and all. Start one and come back to it on any device you're signed in on."}</p>}
        </nav>
      </aside>
    </>
  );
}
