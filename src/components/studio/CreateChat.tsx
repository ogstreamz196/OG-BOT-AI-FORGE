import { useEffect, useRef, useSyncExternalStore } from "react";
import { Box, Check, Clapperboard, Film, Code2, Image as ImageIcon, Loader2, Music2, Plus } from "lucide-react";
import { Btn } from "./ui";
import { Md } from "./Md";
import { cn } from "@/lib/utils";
import { defineTool, plainTool, type LiveChat } from "@/lib/chats";
import { BEAST_NOTE, MAKE_TOOLS, type MakeTool, type Msg, type ToolState } from "@/lib/create-chat";

/** The Create page's conversation, kept with every other chat (history, search, both computers). */
defineTool(
  "chat",
  plainTool(
    ["messages"],
    (s) => {
      const first = ((s["messages"] ?? []) as Msg[]).find((m) => m.role === "user");
      return first ? { title: first.text } : null;
    },
    (s) => Boolean(s["thinking"]),
  ),
);

const EMPTY: Msg[] = [];
const none = () => () => {};
/** A chat's messages, and what OG BOT is doing right now ("" when it isn't). */
export function useConversation(chat: LiveChat | null) {
  const sub = chat?.subscribe ?? none;
  const messages = useSyncExternalStore(sub, () => (chat?.state["messages"] as Msg[] | undefined) ?? EMPTY, () => EMPTY);
  const thinking = useSyncExternalStore(sub, () => (chat?.state["thinking"] as string | undefined) ?? "", () => "");
  /** Goes up each time it's picked in the chat list. */
  const opens = useSyncExternalStore(sub, () => Number(chat?.state["opens"] ?? 0), () => 0);
  return { messages, thinking, opens };
}
export const addMessages = (chat: LiveChat, ...m: Msg[]) => chat.set("messages", (old?: Msg[]) => [...(old ?? []), ...m].slice(-200));
export const editMessage = (chat: LiveChat, id: string, to: Partial<Msg>) => chat.set("messages", (old?: Msg[]) => (old ?? []).map((m) => (m.id === id ? { ...m, ...to } : m)));

const ICON: Record<MakeTool, typeof Box> = { image: ImageIcon, music: Music2, video: Film, musicvideo: Clapperboard, build: Code2, print3d: Box };

function PlanCard({ msg, tools, active, onStart, onChange }: { msg: Msg; tools: ToolState[]; active: boolean; onStart: (tool: MakeTool) => void; onChange: () => void }) {
  const plan = msg.plan ?? [];
  const next = plan.find((s) => !s.opened && tools.some((t) => t.id === s.tool));
  const begun = plan.some((s) => s.opened);
  return (
    <section aria-label="Tool plan" className="mt-3 min-w-0 space-y-3 rounded-xl border border-primary/40 bg-card/80 p-3">
      <ol className="space-y-2">
        {plan.map((s, i) => {
          const Icon = ICON[s.tool];
          const about = MAKE_TOOLS[s.tool];
          const t = tools.find((x) => x.id === s.tool);
          return (
            <li key={s.tool} className="flex min-w-0 items-start gap-3 rounded-lg border border-border/70 bg-background/30 p-3">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">{s.opened ? <Check className="h-4 w-4" aria-label="Opened" /> : <Icon className="h-4 w-4" aria-hidden />}</span>
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <p className="text-sm font-semibold text-foreground">
                  {i + 1}. {about.label}
                </p>
                <p className="text-xs leading-relaxed text-muted-foreground">{s.why || `${about.does}.`}</p>
                <p className="mt-1 text-xs">
                  <span className={cn("font-semibold", t?.ready ? "text-success" : t?.ready === false || !t ? "text-warning" : "text-muted-foreground")}>{t?.note ?? "Not available here"}</span>
                  <span className="text-muted-foreground"> · {BEAST_NOTE[about.beast]}</span>
                </p>
              </div>
            </li>
          );
        })}
      </ol>
      {active && msg.idea && (
        <p className="text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
          <span className="font-semibold text-foreground">Prompt:</span> {msg.idea}
        </p>
      )}
      {active && (
        <div role="group" aria-label="Plan" className="grid min-w-0 grid-cols-1 gap-2 sm:flex sm:flex-wrap">
          {next && (
            <Btn className="min-h-11" onClick={() => onStart(next.tool)}>
              {begun ? `Next: ${MAKE_TOOLS[next.tool].label}` : "Start"}
            </Btn>
          )}
          <Btn variant="ghost" className="min-h-11" onClick={onChange}>
            Change plan
          </Btn>
        </div>
      )}
    </section>
  );
}

/** The talk so far, above the box. */
export function Conversation(p: { messages: Msg[]; thinking: string; tools: ToolState[]; onStart: (m: Msg, tool: MakeTool) => void; onChange: () => void; onRetry: (m: Msg) => void; onStop: () => void; onNew: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const count = p.messages.length;
  useEffect(() => {
    // The newest message, from its first line when it's taller than the box (a long plan on a phone).
    const el = box.current;
    const last = el?.lastElementChild as HTMLElement | null | undefined;
    if (el && last) el.scrollTop = Math.min(el.scrollHeight, last.offsetTop - el.offsetTop);
  }, [count, p.thinking]);
  const lastPlan = p.messages.filter((m) => m.plan?.length).at(-1)?.id;
  return (
    <section aria-label="Conversation" className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-foreground">Chat with OG BOT</h2>
        <button onClick={p.onNew} className="flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-semibold text-foreground transition hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
          <Plus className="h-4 w-4" aria-hidden /> New chat
        </button>
      </div>
      <div ref={box} role="log" aria-label="Messages" tabIndex={0} className="max-h-[55dvh] space-y-3 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:outline-primary">
        {p.messages.map((m, i) =>
          m.role === "user" ? (
            <p key={m.id} className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary/20 px-4 py-2.5 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">
              <span className="sr-only">You: </span>
              {m.text}
            </p>
          ) : (
            <div key={m.id} className={cn("max-w-[95%] rounded-2xl rounded-bl-md border bg-card/60 px-4 py-2.5 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere] sm:max-w-[85%]", m.failed ? "border-warning/50" : "border-border/70")}>
              <span className="sr-only">OG BOT: </span>
              <Md text={m.text} />
              {m.failed && i === count - 1 && !p.thinking && (
                <Btn variant="ghost" className="mt-2 min-h-11" onClick={() => p.onRetry(m)}>
                  Try again
                </Btn>
              )}
              {!!m.plan?.length && <PlanCard msg={m} tools={p.tools} active={m.id === lastPlan && !p.thinking} onStart={(t) => p.onStart(m, t)} onChange={p.onChange} />}
            </div>
          ),
        )}
        {p.thinking && (
          <div role="status" className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" aria-hidden />
            <span className="min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">{p.thinking}</span>
            <button onClick={p.onStop} className="min-h-11 rounded-lg px-3 font-semibold text-primary focus-visible:outline-2 focus-visible:outline-primary">
              Stop
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
