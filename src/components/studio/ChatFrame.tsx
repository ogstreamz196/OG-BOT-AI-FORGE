import { Fragment, useEffect, type ReactNode } from "react";
import { Loader2, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { MACHINE_LABEL } from "@/lib/drive-link";
import { newChat, syncChats, useChatProblem, useChats, useCurrentChat, useIsOpening, type ChatTool, type LiveChat } from "@/lib/chats";

/** Shows the chat a tool has open. Its name, where it's saved and New sit on top (`bare`: the tool has its own header). */
export function ChatFrame({ tool, bare, children }: { tool: ChatTool; bare?: boolean; children: (chat: LiveChat) => ReactNode }) {
  const chat = useCurrentChat(tool);
  const opening = useIsOpening(chat);
  const saved = useChats().find((c) => c.id === chat?.id);
  const problem = useChatProblem();
  useEffect(() => void syncChats(), []);
  if (!chat || opening)
    return (
      <p role="status" className="flex items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Opening your last chat
      </p>
    );
  const body = <Fragment key={chat.key}>{children(chat)}</Fragment>;
  if (bare) return body;
  return (
    <>
      {saved && (
        <div className={cn("mx-auto mb-3 flex w-full items-center gap-3", tool === "print3d" && "max-w-3xl")}>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">{saved.title}</p>
            <p className={problem ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {problem || (saved.on.length ? `Saved on the ${saved.on.map((m) => MACHINE_LABEL[m]).join(" and the ")}` : "Saved on this device")}
            </p>
          </div>
          <button onClick={() => newChat(tool)} className="flex min-h-10 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold text-foreground transition hover:border-primary">
            <Plus className="h-4 w-4" aria-hidden /> New
          </button>
        </div>
      )}
      {body}
    </>
  );
}
