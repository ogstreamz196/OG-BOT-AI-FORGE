import { useEffect, useId, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { python } from "@codemirror/lang-python";
import { sql } from "@codemirror/lang-sql";
import { json } from "@codemirror/lang-json";
import { oneDark } from "@codemirror/theme-one-dark";
import {
  Brain,
  Code2,
  Copy,
  Download,
  Eye,
  FileCode,
  Hammer,
  HardDrive,
  Loader2,
  Plus,
  Send,
  Square,
  Terminal,
  Trash2,
  X,
} from "lucide-react";
import { Btn, inputCls } from "./ui";
import { SplitView } from "./SplitView";
import { cn } from "@/lib/utils";
import { connectors, useConnectors } from "@/lib/connectors";
import { usePersistentState } from "@/hooks/use-persistent-state";
import { setActiveModel } from "@/lib/engine-status";
import { workspace } from "@/lib/workspace";
import { streamOllama, OLLAMA_URL, type ChatMsg } from "@/lib/mv-pipeline";
import {
  DEV_MODES,
  DEV_SUITE,
  DEV_SAMPLES,
  langFor,
  parseFiles,
  previewDoc,
  previewable,
  restoreBatch,
  splitThink,
  type DevMode,
  type GenFile,
} from "@/lib/dev-workbench";
import { report } from "@/lib/error-log";
import { useDriveLink } from "@/lib/drive-link";
import { chatRef, defineTool, newChat, plainTool, useChatState, type LiveChat } from "@/lib/chats";
import { ChatFrame } from "./ChatFrame";

type Turn = { role: "user" | "assistant"; text: string; model?: string };

function extFor(name: string) {
  const l = langFor(name);
  if (l === "typescript" || l === "tsx")
    return [javascript({ typescript: true, jsx: l === "tsx" })];
  if (l === "javascript" || l === "jsx") return [javascript({ jsx: l === "jsx" })];
  if (l === "html") return [html()];
  if (l === "css") return [css()];
  if (l === "python") return [python()];
  if (l === "sql") return [sql()];
  if (l === "json") return [json()];
  return [];
}

function save(name: string, content: string, crlf = false) {
  const url = URL.createObjectURL(
    new Blob([crlf ? content.replace(/\r?\n/g, "\r\n") : content], {
      type: "application/octet-stream",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name.split("/").pop() || name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** Merge freshly parsed files into the tabs: same name → replace, new name → new tab. */
function merge(tabs: GenFile[], incoming: GenFile[]): GenFile[] {
  const out = [...tabs];
  for (const f of incoming) {
    const i = out.findIndex((t) => t.name === f.name);
    if (i >= 0) out[i] = f;
    else out.push(f);
  }
  return out;
}

const OLD: Record<string, string> = { mode: "og-dev-mode", model: "og-dev-model", turns: "og-dev-turns", files: "og-dev-files", active: "og-dev-active", projectName: "og-dev-project" };
defineTool(
  "dev",
  plainTool(
    Object.keys(OLD),
    (s) => {
      const first = (s["turns"] as Turn[] | undefined)?.find((t) => t.role === "user")?.text;
      return first || (s["files"] as GenFile[] | undefined)?.length ? { title: first ?? String(s["projectName"] ?? "Code") } : null;
    },
    (s) => s["busy"] === true,
    OLD,
  ),
);

export const DevWorkbench = () => (
  <ChatFrame tool="dev" bare>
    {(chat) => <DevDesk chat={chat} />}
  </ChatFrame>
);

function DevDesk({ chat: session }: { chat: LiveChat }) {
  useConnectors();
  const base = connectors.configOf("ollama")["baseUrl"]?.trim() || OLLAMA_URL;
  const [mode, setMode] = useChatState<DevMode>(session, "mode", "fullstack");
  const [model, setModel] = useChatState(session, "model", DEV_MODES.fullstack.model);
  const [turns, setTurns] = useChatState<Turn[]>(session, "turns", []);
  const [files, setFiles] = useChatState<GenFile[]>(session, "files", []);
  const [active, setActive] = useChatState(session, "active", "");
  const [view, setView] = usePersistentState<"code" | "preview">("og-dev-view", "code");
  const [q, setQ] = useState("");
  const drive = useDriveLink();
  const driveBase = drive.mode === "local" || drive.mode === "remote" ? drive.base : null;
  const [projectName, setProjectName] = useChatState(session, "projectName", "dev-project");
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const saveToDrive = async () => {
    if (!driveBase) return;
    setSaveMsg("Saving…");
    try {
      const r = await fetch(`${driveBase}/og/projects/save`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project: projectName,
          files: files.map((f) => ({ name: f.name, content: f.content })),
        }),
      });
      const j = (await r.json()) as {
        ok?: boolean;
        folder?: string;
        written?: string[];
        error?: string;
      };
      setSaveMsg(
        j.ok
          ? `Saved ${j.written?.length ?? 0} file(s) to ${j.folder}`
          : `Not saved: ${j.error ?? r.status}`,
      );
    } catch {
      setSaveMsg("Couldn't reach the drive.");
    }
  };
  const [live, setLive] = useChatState(session, "live", "");
  const [busy, setBusy] = useChatState(session, "busy", false);
  const [err, setErr] = useChatState<string | null>(session, "err", null);
  const abort = chatRef<AbortController | null>(session, "abort", null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => setActiveModel(model), [model]);
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [turns.length, live]);

  const pickMode = (m: DevMode) => {
    setMode(m);
    setModel(DEV_MODES[m].model);
  };
  const fileLabelId = useId();
  const current = files.find((f) => f.name === active) ?? files[0];
  const canPreview = previewable(files);
  const doc = useMemo(() => (canPreview ? previewDoc(files) : ""), [files, canPreview]);

  const send = async () => {
    const prompt = q.trim();
    if (!prompt || busy) return;
    setQ("");
    setErr(null);
    setBusy(true);
    const ctl = new AbortController();
    abort.current = ctl;
    const context =
      mode === "refactor" && files.length
        ? `\n\nCurrent files:\n${files.map((f) => `### \`${f.name}\`\n\`\`\`${f.lang}\n${f.content}\n\`\`\``).join("\n\n")}`
        : "";
    const history: ChatMsg[] = turns
      .slice(-6)
      .map((t) => ({ role: t.role, content: splitThink(t.text).answer.slice(0, 6000) }));
    setTurns((t) => [...t, { role: "user", text: prompt }]);
    let text = "";
    let frame = 0;
    const flush = () => {
      frame = 0;
      setLive(text);
      const parsed = parseFiles(splitThink(text).answer);
      if (parsed.length) {
        setFiles((cur) => merge(cur, parsed));
        setActive((a) =>
          a && parsed.some((p) => p.name === a) ? a : parsed[parsed.length - 1]!.name,
        );
      }
    };
    try {
      await streamOllama({
        baseUrl: base,
        model,
        signal: ctl.signal,
        temperature: mode === "fullstack" ? 0.2 : 0.4,
        messages: [
          { role: "system", content: DEV_MODES[mode].system },
          ...history,
          { role: "user", content: prompt + context },
        ],
        onToken: (tok) => {
          text += tok;
          if (!frame) frame = requestAnimationFrame(flush); // render once per frame: smooth even at 80+ tok/s
        },
      });
    } catch (e) {
      if (!ctl.signal.aborted) {
        setErr(e instanceof Error ? e.message : String(e));
        report("engine", e, { tool: "dev", model, mode });
      }
    } finally {
      if (frame) cancelAnimationFrame(frame);
      flush();
      setTurns((t) => [...t, { role: "assistant", text, model }]);
      setLive("");
      setBusy(false);
      abort.current = null;
    }
  };

  const toBuild = () => {
    const web = files.filter((f) =>
      /^(index\.html|styles\.css|app\.js)$/i.test(f.name.split("/").pop() ?? ""),
    );
    if (web.length)
      workspace.writeFiles(
        Object.fromEntries(web.map((f) => [f.name.split("/").pop()!, f.content])),
      );
  };

  const chat = (
    <div className="flex h-full min-w-0 flex-col overflow-y-auto">
      <div className="shrink-0 space-y-2 border-b border-border/60 bg-card/40 p-3">
        <div className="flex items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
          <Terminal className="h-3.5 w-3.5 text-primary" aria-hidden /> Work mode
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Work mode">
          {(Object.keys(DEV_MODES) as DevMode[]).map((m) => {
            const Icon = m === "refactor" ? Brain : m === "fullstack" ? Code2 : Terminal;
            return (
              <button
                key={m}
                type="button"
                aria-pressed={mode === m}
                onClick={() => pickMode(m)}
                className={cn(
                  "flex min-h-11 min-w-0 flex-1 basis-[7.5rem] items-center gap-1.5 rounded-xl border px-2 py-2 text-left text-xs font-semibold leading-snug transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset [overflow-wrap:anywhere]",
                  mode === m
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden /> <span className="min-w-0">{DEV_MODES[m].label}</span>
              </button>
            );
          })}
        </div>
        <p
          className={cn(
            "rounded-lg border border-border/60 bg-background/35 px-3 py-2 text-xs leading-relaxed [overflow-wrap:anywhere]",
            mode === "automation" ? "text-warning" : "text-muted-foreground",
          )}
        >
          {DEV_MODES[mode].what}
        </p>
        {turns.length > 0 && (
          <Btn variant="ghost" className="min-h-11 w-full focus-visible:ring-2 focus-visible:ring-primary" onClick={() => newChat("dev", { mode, model })}>
            <Plus className="mr-1 inline h-3.5 w-3.5" /> New chat
          </Btn>
        )}
        <select
          aria-label="Model"
          className={cn(inputCls, "min-h-11 min-w-0")}
          value={model}
          onChange={(e) => setModel(e.target.value)}
        >
          {DEV_SUITE.map((m) => (
            <option key={m.tag} value={m.tag}>
              {m.tag} · {m.role}
            </option>
          ))}
        </select>
      </div>
      <div className="min-h-[72px] min-w-0 flex-1 space-y-3 overflow-auto px-3 py-4 text-sm leading-relaxed [overflow-wrap:anywhere]">
        {turns.length === 0 && !live && (
          <p className="og-hairline rounded-xl bg-card/45 p-3 text-sm leading-relaxed text-muted-foreground">{DEV_MODES[mode].hint}</p>
        )}
        {[...turns, ...(live ? [{ role: "assistant" as const, text: live, model }] : [])].map(
          (t, i) => {
            if (t.role === "user")
              return (
                <div key={i} className="ml-4 whitespace-pre-wrap rounded-xl bg-secondary/15 p-3 sm:ml-6">
                  {t.text}
                </div>
              );
            const { think, answer, thinking } = splitThink(t.text);
            const prose = answer.replace(
              /```[\s\S]*?(```|$)/g,
              (m) => `[code → ${parseFiles(m)[0]?.name ?? "tab"}]`,
            );
            return (
              <div key={i} className="space-y-1">
                <div className="font-mono text-[10px] text-muted-foreground">{t.model}</div>
                {think && (
                  <details open={thinking} className="rounded border border-border bg-card p-2">
                    <summary className="cursor-pointer text-[11px] text-secondary">
                      {thinking
                        ? "Thinking…"
                        : `Thought chain (${think.split(/\s+/).length} words)`}
                    </summary>
                    <div className="mt-1 whitespace-pre-wrap text-muted-foreground">{think}</div>
                  </details>
                )}
                {prose.trim() && <div className="whitespace-pre-wrap">{prose.trim()}</div>}
              </div>
            );
          },
        )}
        {busy && !live && <div className="animate-pulse text-primary">Loading {model}…</div>}
        {err && (
          <div role="alert" className="font-mono text-destructive">
            {err}
          </div>
        )}
        <div ref={end} />
      </div>
      <div className="flex shrink-0 gap-2 border-t border-border/60 bg-card/40 p-3">
        <textarea
          aria-label="Prompt"
          className={cn(inputCls, "min-h-[72px] min-w-0 flex-1 resize-none leading-relaxed")}
          placeholder={DEV_MODES[mode].hint}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send();
          }}
        />
        <div className="flex flex-col gap-1">
          {busy ? (
            <Btn variant="danger" title="Stop generating" className="flex min-h-11 min-w-11 items-center justify-center px-2 focus-visible:ring-2 focus-visible:ring-primary" onClick={() => abort.current?.abort()}>
              <Square className="h-4 w-4" aria-hidden /><span className="sr-only">Stop generating</span>
            </Btn>
          ) : (
            <Btn
              onClick={() => void send()}
              disabled={!q.trim()}
              title="Send prompt"
              className="flex min-h-11 min-w-11 items-center justify-center gap-1 px-2 focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Send className="h-4 w-4" aria-hidden /><span className="sr-only">Send prompt</span>
            </Btn>
          )}
          <Btn variant="ghost" title="Clear turns" onClick={() => setTurns([])} disabled={busy} className="flex min-h-11 min-w-11 items-center justify-center px-2 focus-visible:ring-2 focus-visible:ring-primary">
            <Trash2 className="h-4 w-4" aria-hidden /><span className="sr-only">Clear turns</span>
          </Btn>
        </div>
      </div>
    </div>
  );

  const workspacePane = (
    <div className="flex h-full min-w-0 flex-col overflow-y-auto">
      <div className="shrink-0 border-b border-border/60 bg-card/40">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2">
          <div className="flex min-w-0 items-center gap-2 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
            <FileCode className="h-4 w-4 shrink-0 text-primary" aria-hidden /> Files
            <span className="rounded-full border border-border bg-background/60 px-2 py-0.5 tabular-nums">{files.length}</span>
          </div>
          <div role="group" aria-label="Editor view" className="flex max-w-full flex-wrap gap-1 rounded-xl border border-border bg-background/40 p-1">
            <button
              type="button"
              aria-pressed={view === "code"}
              onClick={() => setView("code")}
              className={cn(
                "flex min-h-11 min-w-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset",
                view === "code" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Code2 className="h-4 w-4 shrink-0" aria-hidden /> Code
            </button>
            <button
              type="button"
              aria-pressed={view === "preview"}
              onClick={() => setView("preview")}
              className={cn(
                "flex min-h-11 min-w-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset",
                view === "preview" ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Eye className="h-4 w-4 shrink-0" aria-hidden /> Preview
            </button>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2 px-3 py-2">
          <div role="group" aria-label="Open files" className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:thin]">
            {files.length === 0 && <span className="text-xs text-muted-foreground">No files open</span>}
            {files.map((f, i) => (
              <div
                key={f.name}
                role="group"
                aria-label={`File ${f.name}`}
                className={cn(
                  "flex max-w-full shrink-0 items-stretch rounded-xl border",
                  current?.name === f.name
                    ? "border-primary/70 bg-primary/15 text-primary"
                    : "border-border bg-background/50 text-muted-foreground",
                )}
              >
                <button
                  type="button"
                  aria-pressed={current?.name === f.name}
                  title={f.name}
                  onClick={() => {
                    setActive(f.name);
                    setView("code");
                  }}
                  className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-l-xl px-3 font-mono text-xs hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                >
                  <FileCode className="h-4 w-4 shrink-0" aria-hidden />
                  <span id={`${fileLabelId}-${i}`} className="min-w-0 truncate">{f.name}</span>
                  {!f.complete && busy && <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />}
                </button>
                <button
                  type="button"
                  aria-label="Close file"
                  aria-describedby={`${fileLabelId}-${i}`}
                  title={`Close ${f.name}`}
                  onClick={() => setFiles(files.filter((x) => x.name !== f.name))}
                  className="flex min-h-11 w-11 shrink-0 items-center justify-center rounded-r-xl border-l border-border/60 hover:bg-primary/10 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
            ))}
          </div>
          <button
            type="button"
            title="New file"
            aria-label="New file"
            onClick={() => {
              const n = prompt("File name", "notes.md");
              if (n) {
                setFiles([...files, { name: n, lang: langFor(n), content: "", complete: true }]);
                setActive(n);
              }
            }}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border bg-background/50 text-primary hover:border-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <Plus className="h-5 w-5" aria-hidden />
          </button>
        </div>
      </div>
      <div className="min-h-[120px] min-w-0 flex-1 overflow-auto">
        {view === "preview" ? (
          canPreview ? (
            <iframe
              title="Live preview"
              sandbox="allow-scripts allow-forms allow-modals"
              srcDoc={doc}
              className="h-full w-full bg-white"
            />
          ) : (
            <div className="m-3 rounded-xl border border-border bg-card/50 p-4 text-sm leading-relaxed text-muted-foreground">
              <Eye className="mb-3 h-6 w-6 text-primary" aria-hidden />
              No web page to preview yet. Ask for an <code>index.html</code> (with CSS/JS) and it
              renders here live while it streams.
            </div>
          )
        ) : current ? (
          <CodeMirror
            value={current.content}
            height="100%"
            className="h-full text-[13px]"
            theme={oneDark}
            extensions={extFor(current.name)}
            onChange={(v) =>
              setFiles(files.map((f) => (f.name === current.name ? { ...f, content: v } : f)))
            }
          />
        ) : (
          <div className="space-y-4 p-4 text-sm text-muted-foreground">
            <div className="og-hairline rounded-2xl bg-card/50 p-4">
              <Code2 className="mb-3 h-7 w-7 text-primary" aria-hidden />
              <h3 className="mb-2 font-display text-base uppercase tracking-wide text-foreground">Start building</h3>
              <p className="leading-relaxed">
              Generated files open here as tabs. Paste your own code with + to refactor it, or start
              from one of these:
              </p>
            </div>
            <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">
              {DEV_SAMPLES.map((ex) => (
                <button
                  key={ex}
                  onClick={() => {
                    setQ(ex);
                    if (/^Refactor/.test(ex)) pickMode("refactor");
                    else if (/PowerShell|script/i.test(ex)) pickMode("automation");
                    else pickMode("fullstack");
                  }}
                  className="og-hairline min-h-11 rounded-xl bg-card/50 p-3 text-left leading-relaxed text-foreground/90 transition hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [overflow-wrap:anywhere]"
                >
                  {ex}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 border-t border-border/60 bg-card/40 p-3 [&_button]:min-h-11 [&_button]:focus-visible:ring-2 [&_button]:focus-visible:ring-primary">
        <Btn
          variant="ghost"
          disabled={!current}
          onClick={() => current && void navigator.clipboard?.writeText(current.content)}
        >
          <Copy className="mr-1 inline h-3 w-3" />
          Copy
        </Btn>
        <Btn
          variant="ghost"
          disabled={!current}
          onClick={() => current && save(current.name, current.content)}
        >
          <Download className="mr-1 inline h-3 w-3" />
          Download file
        </Btn>
        {driveBase ? (
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <input
              aria-label="Project folder name"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value.replace(/[^\w.-]/g, "-"))}
              className="min-h-11 w-32 max-w-full rounded-lg border border-border bg-background px-2 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
            <Btn
              variant="ghost"
              disabled={!files.length || !projectName}
              onClick={() => void saveToDrive()}
            >
              <HardDrive className="mr-1 inline h-3 w-3" />
              Save to drive
            </Btn>
          </span>
        ) : (
          <Btn
            variant="ghost"
            disabled={!files.length}
            onClick={() => save("write_files.bat", restoreBatch(files), true)}
            title="Plug in the drive to save straight to it"
          >
            <Hammer className="mr-1 inline h-3 w-3" />
            Generate Batch Script
          </Btn>
        )}
        {saveMsg && (
          <span className="max-w-full self-center text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]" role="status">
            {saveMsg}
          </span>
        )}
        {files.some((f) =>
          /^(index\.html|styles\.css|app\.js)$/i.test(f.name.split("/").pop() ?? ""),
        ) && (
          <Btn variant="ghost" onClick={toBuild}>
            Open in Build
          </Btn>
        )}
      </div>
    </div>
  );

  return (
    <SplitView
      id="dev"
      left={chat}
      right={workspacePane}
      leftLabel="Chat"
      rightLabel="Code & Preview"
    />
  );
}
