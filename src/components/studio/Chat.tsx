import { useEffect, useRef, useState } from "react";
import { driveLink, prepareEngine, useDriveLink } from "@/lib/drive-link";
import { leadJob } from "@/lib/jobs";
import { makerOf } from "@/lib/media-gen";
import { chatRef, defineTool, findChat, newChat, openChat, showChat, LiveChat, useChatState } from "@/lib/chats";
import { ChatFrame } from "./ChatFrame";
import {
  Send,
  Sparkles,
  Cpu,
  Square,
  Undo2,
  Eye,
  ImagePlus,
  X,
  Plus,
  FileCode2,
} from "lucide-react";
import { inputCls } from "./ui";
import { Md } from "./Md";
import { cn } from "@/lib/utils";
import { slashReply } from "./Agent";
import { planEdit } from "@/lib/agent-edits";
import { workspace, useWorkspace, type Files } from "@/lib/workspace";
import { usage } from "@/lib/usage";
import { models, useModels } from "@/lib/models";
import { connectors } from "@/lib/connectors";
import { buildHandoff } from "@/lib/build-handoff";
import { describeImage, generateEdit, pingOllama, quickChat } from "@/lib/local-ai";
import { permissions } from "@/lib/permissions";
import { brain, CLOUD_NAME, cloudCtx, cloudRoutes, whoDoes } from "@/lib/brain";
import { askCloud } from "@/lib/cloud-ai";
import { plansOn } from "@/lib/planner";
import { dispatch, overLimit } from "@/lib/orchestrator";
import {
  diffHunks,
  lineDiff,
  makeEdit,
  trimEdits,
  undoPatch,
  type EditRecord,
} from "@/lib/chat-edits";
import { checkSite, fixRequest, whatWasTested } from "@/lib/site-check";
import { codeOnly, orderMissing, unembed, waiting, type Slot } from "@/lib/site-media";
import { claudePeer, cloudBrief, cloudEdit, countMedia, inventedContacts, isBig, leftOff, localBrief, mediaNote, settleStyles, taskFor, wantsBrief, type Brief } from "@/lib/site-manager";
import { makeMedia } from "@/lib/site-studio";

export type Msg = {
  role: "you" | "ai" | "sys";
  text: string;
  /** The change this message made, so it can be viewed and undone. */
  edit?: EditRecord;
  editTrimmed?: boolean;
  undone?: boolean;
  /** Step-by-step notes behind an edit (shown folded). */
  log?: string[];
};

/** Quick asks: what the chip says → what OG BOT is asked. */
const TEST_ASK = "Test the site";
/** "make the pictures": carry on with the ones still waiting, without rewriting the page. */
const MAKE_ASK = /^(?:please )?(?:make|finish|create|retry|try) (?:all )?(?:the |my )?(?:missing |rest of the )?(?:pictures?|images?|photos?|media|videos?)(?: again)?[.!]?$/i;
const SUGGESTIONS: [string, string][] = [
  ["Start a landing page", "/scaffold mysite landing"],
  ["Add a hero", "Add a hero"],
  ["Add a features grid", "Add a features grid"],
  ["Add a pricing table", "Add a pricing table"],
  ["Add a contact form", "Add a contact form"],
  ["Add a footer", "Add a footer"],
  ["Dark mode toggle", "Add a dark mode toggle"],
  ["Title: OG BOT", "Set the title to OG BOT"],
];

const CHAT_GREETING: Msg[] = [
  {
    role: "sys",
    text: "OG BOT here, powering your OFFLINE FORGE · 100% offline. Describe a change and I'll edit your app; the preview updates live.",
  },
];

const VISION_RE = /vision|llava|moondream|bakllava|minicpm-v/i;

/** One edit as a card: what changed, View changes, Undo this edit. */
function EditCard({ msg, onUndo }: { msg: Msg; onUndo: () => void }) {
  const [open, setOpen] = useState(false);
  const e = msg.edit;
  const names = e ? Object.keys(e.files) : [];
  return (
    <div className="mt-3 min-w-0 rounded-xl border border-border/70 bg-background/50 p-3 text-xs">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground">
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-primary" />
          <span className="min-w-0 truncate" title={names.join(", ") || "files"}>{names.join(", ") || "files"}</span>
          {e && (
            <span className="shrink-0 font-mono">
              <span className="text-success">+{e.added}</span>{" "}
              <span className="text-destructive">−{e.removed}</span>
            </span>
          )}
        </span>
        {msg.undone ? (
          <span className="ml-auto text-muted-foreground">undone</span>
        ) : (
          <span className="flex min-w-0 max-w-full flex-wrap gap-1.5">
            {e && (
              <button
                onClick={() => setOpen(!open)}
                aria-expanded={open}
                className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border border-border px-2.5 py-2 text-left font-semibold leading-snug text-primary transition hover:border-primary hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Eye className="h-4 w-4 shrink-0" aria-hidden />
                {open ? "Hide changes" : "View changes"}
              </button>
            )}
            {e && (
              <button
                onClick={onUndo}
                className="flex min-h-11 min-w-0 items-center gap-1.5 rounded-lg border border-border px-2.5 py-2 text-left font-semibold leading-snug text-destructive transition hover:border-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
              >
                <Undo2 className="h-4 w-4 shrink-0" aria-hidden />
                Undo this edit
              </button>
            )}
          </span>
        )}
      </div>
      {msg.editTrimmed && !e && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          Older edit: use Undo in the preview toolbar to step back.
        </p>
      )}
      {open && e && (
        <div className="mt-3 max-h-72 min-w-0 space-y-2 overflow-auto">
          {names.map((n) => (
            <div key={n}>
              <div className="mb-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{n}</div>
              <pre className="overflow-x-auto rounded-lg bg-[#0a0d18] p-2 font-mono text-xs leading-relaxed [overflow-wrap:anywhere]">
                {diffHunks(lineDiff(e.files[n]!.before, e.files[n]!.after)).map((l, i) => (
                  <span
                    key={i}
                    className={cn(
                      "block whitespace-pre-wrap",
                      l.t === "add" && "bg-success/10 text-success",
                      l.t === "del" && "bg-destructive/10 text-destructive",
                      l.t === "gap" && "text-muted-foreground/70 italic",
                    )}
                  >
                    {l.t === "add" ? "+ " : l.t === "del" ? "- " : l.t === "gap" ? "" : "  "}
                    {l.s}
                  </span>
                ))}
              </pre>
            </div>
          ))}
        </div>
      )}
      {msg.log && msg.log.length > 0 && (
        <details className="mt-1 text-[11px] text-muted-foreground">
          <summary className="min-h-11 cursor-pointer rounded py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">Steps</summary>
          <ul className="mt-1 list-disc pl-4">
            {msg.log.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const talked = (msgs: unknown) => ((msgs ?? []) as Msg[]).find((x) => x.role === "you")?.text;
const OLD_CHAT = "og-chat-v2:";
defineTool("build", {
  keys: ["msgs", "project"],
  busy: (s) => s["busy"] === true,
  async save(s) {
    const first = talked(s["msgs"]);
    const project = String(s["project"] ?? "");
    const w = workspace.filesOf(project);
    return first && w ? { title: first.replace(/^\/scaffold (\S+).*/, "New site: $1"), tag: project, data: { project, msgs: s["msgs"], files: w.files, at: w.at } } : null;
  },
  load: async (d) => d as Record<string, unknown>,
  // One conversation per project was kept in this browser before there were chats.
  legacy: () => {
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(OLD_CHAT)) continue;
      try {
        const msgs = JSON.parse(localStorage.getItem(k) ?? "[]") as Msg[];
        if (talked(msgs)) out.push({ project: k.slice(OLD_CHAT.length), msgs });
      } catch {
        // unreadable: skip it
      }
    }
    return out;
  },
});

/** Show this project's latest chat, or a new one. */
function chatFor(project: string) {
  const c = findChat("build", project, (s) => s["project"]);
  if (c instanceof LiveChat) showChat(c);
  else if (c) void openChat(c).catch(() => newChat("build", { project }));
  else newChat("build", { project });
}

export const Chat = () => (
  <ChatFrame tool="build" bare>
    {(chat) => <BuildChat chat={chat} />}
  </ChatFrame>
);

function BuildChat({ chat }: { chat: LiveChat }) {
  const ws = useWorkspace();
  const driveBase = useDriveLink().base;
  // Opening the Build chat loads the chat model (and drops idle image models) before you type.
  useEffect(() => void prepareEngine("chat"), [driveBase]);
  const m = useModels(); // re-render when the live model list / active model changes
  const activeTag = models.activeTag();
  const [msgs, setMsgs] = useChatState<Msg[]>(chat, "msgs", CHAT_GREETING);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useChatState(chat, "busy", false);
  const [checking, setChecking] = useChatState(chat, "checking", false);
  const [progress, setProgress] = useChatState<{ chars: number; tokPerSec: number | null } | null>(
    chat,
    "progress",
    null,
  );
  /** What the manager's helpers are doing right now ("Making picture 2 of 4"). */
  const [doing, setDoing] = useChatState(chat, "doing", "");
  const [image, setImage] = useState<{ name: string; b64: string; url: string } | null>(null);
  const [newProject, setNewProject] = useState<string | null>(null);
  const abortRef = chatRef<AbortController | null>(chat, "abort", null);
  /** How often it was opened from the history. */
  const [opens] = useChatState(chat, "opens", 0);
  // A chat belongs to a project. Opened from the history, it brings its project along; picking another project
  // shows that one's chat; a project made by this chat (/scaffold) becomes its own.
  useEffect(() => {
    const s = chat.state as { project?: string; files?: Files; at?: number };
    const at = workspace.get().project;
    if (opens !== (chat.mem["opens"] ?? 0) && s.project) {
      chat.mem["opens"] = opens;
      const files = s.files ?? workspace.filesOf(s.project)?.files;
      if (files) return workspace.bring(s.project, files, s.at ?? 0);
    }
    if (!s.project || chat.busy) chat.set("project", at);
    else if (s.project !== at) chatFor(at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, ws.project, opens]);
  // The site is part of the chat, so changes to it are saved too.
  const rev = useRef(ws.rev);
  useEffect(() => {
    if (rev.current !== ws.rev && chat.state["project"] === ws.project) chat.touch();
    rev.current = ws.rev;
  }, [chat, ws.rev, ws.project]);
  const fileRef = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [msgs]);

  // Learn what's actually installed on the local engine as soon as it's
  // connected, so the header and default model reflect reality (not the manual
  // catalog). Re-checks when the Ollama connector config changes.
  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      const base = connectors.isEnabled("ollama") ? connectors.configOf("ollama")["baseUrl"] : null;
      if (!base) return;
      const health = await pingOllama(base);
      if (!cancelled && health.ok) models.syncLive(health.models);
    };
    void sync();
    const unsub = connectors.subscribe(() => void sync());
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  const push = (msg: Msg) => setMsgs((l) => trimEdits([...l, msg].slice(-300)));

  const stream = (lines: string[]) => {
    if (lines.length === 0) {
      setBusy(false);
      return;
    }
    lines.forEach((line, i) => {
      setTimeout(
        () => {
          push({ role: "ai", text: line });
          if (i === lines.length - 1) setBusy(false);
        },
        55 * (i + 1),
      );
    });
  };

  /** Apply a change and post it as one reviewable, undoable message. */
  const apply = (patch: Files, text: string, log?: string[]) => {
    const edit = makeEdit(workspace.get().files, patch);
    if (edit) {
      workspace.writeFiles(patch);
      usage.record("edits");
    }
    push({
      role: "ai",
      text: edit ? text : `${text} (nothing needed changing)`,
      ...(edit ? { edit } : {}),
      ...(log?.length ? { log } : {}),
    });
  };

  const undo = (i: number) => {
    const msg = msgs[i];
    if (!msg?.edit) return;
    const { patch, changedSince } = undoPatch(msg.edit, workspace.get().files);
    if (
      changedSince.length &&
      !window.confirm(
        `${changedSince.join(", ")} changed after this edit. Undo it anyway? Later changes to those files will be replaced.`,
      )
    )
      return;
    workspace.writeFiles(patch);
    setMsgs((l) => [
      ...l.map((x, j) => (j === i ? { ...x, undone: true } : x)),
      {
        role: "sys" as const,
        text: `Undid an edit to ${Object.keys(msg.edit!.files).join(", ")}.`,
      },
    ]);
  };

  const ruleEngine = (text: string, note?: string) => {
    const { patch, log } = planEdit(workspace.get().files, text);
    const summary = log.at(-1) ?? "Done.";
    apply(patch, note ? `${note}\n\n${summary}` : summary, log.slice(0, -1));
    setBusy(false);
  };

  /** Use the site like a visitor; whatever is broken, OG BOT fixes (up to 2 tries) and tests again. */
  const testAndFix = async (
    text: string,
    signal: AbortSignal,
    ai: { ollama: string; model: string; opts: NonNullable<Parameters<typeof generateEdit>[4]> } | null,
    step: (t: string) => void = () => {},
    /** The manager's plan, and everything the owner has said or already had on the page (other contact details are made up). */
    plan?: { brief: Brief | null; known: string },
  ) => {
    const test = async () => {
      step("Testing the site");
      setChecking(true);
      const r = await checkSite(workspace.get().files, signal).finally(() => setChecking(false));
      const off = plan && leftOff(plan.brief, workspace.get().files);
      if (off) r.issues.push({ kind: "missing", text: off });
      const made = plan ? inventedContacts(workspace.get().files, plan.known) : [];
      if (made.length) r.issues.push({ kind: "structure", text: `The page shows contact details the owner never gave (${made.join(", ")}). Take them out, with the line or link they're in.` });
      return r;
    };
    let r = await test();
    for (let attempt = 1; ai && r.issues.length && attempt <= 2 && !signal.aborted; attempt++) {
      push({
        role: "ai",
        text: `Tested the site: found ${r.issues.length} problem${r.issues.length > 1 ? "s" : ""}. Fixing (try ${attempt} of 2)…`,
        log: r.issues.map((i) => i.text),
      });
      step(`Fixing what the test found (try ${attempt} of 2)`);
      const fix = await generateEdit(ai.ollama, ai.model, fixRequest(r.issues, text), codeOnly(workspace.get().files), ai.opts);
      setProgress(null);
      apply(fix.files, fix.message);
      orderPictures(plan?.brief?.pictures ?? [], plan?.brief?.about ?? "");
      r = await test();
    }
    if (signal.aborted) return r.issues;
    push(
      r.issues.length
        ? {
            role: "ai",
            text: `Not finished: ${r.issues.length} problem${r.issues.length > 1 ? "s" : ""} ${ai ? "I couldn't fix. Tell me more, or undo the last edit." : "found. Fixing them needs the AI engine."}\n${r.issues.map((i) => `- ${i.text}`).join("\n")}`,
          }
        : { role: "sys", text: `✓ Tested: ${whatWasTested(r.did)}. No problems found.` },
    );
    return r.issues;
  };

  /** Tidy up after the writer. Every picture the page asks for gets a real file; a soft backdrop holds its place until it's made. */
  const orderPictures = (planned: Slot[], about: string) => {
    const files = workspace.get().files;
    const patch = { ...settleStyles(files), ...orderMissing({ ...files, ...settleStyles(files) }, planned, about) };
    if (Object.keys(patch).length) workspace.writeFiles(patch);
  };

  /** Send the waiting pictures to the RTX 5080's queue and put each into the site as it's finished. */
  const makePictures = async (signal: AbortSignal, step: (t: string) => void = () => {}) => {
    const { project, files } = workspace.get();
    const slots = waiting(files);
    if (!slots.length || signal.aborted) return;
    push({ role: "ai", text: `Making ${countMedia(slots)} on the RTX 5080. ${slots.length === 1 ? "It goes" : "They go"} into the site as ${slots.length === 1 ? "it's" : "they're"} finished.`, log: slots.map((s) => `${s.file}: ${s.prompt}`) });
    const r = await makeMedia(slots, {
      chat: chat.id,
      signal,
      say: (t) => {
        setDoing(t);
        step(t.split(" · ")[0]!);
      },
      place: (s, url) => workspace.fillIn(project, s.file, url),
    }).finally(() => setDoing(""));
    if (signal.aborted) return;
    push({ role: "ai", text: mediaNote(r.made, r.left, r.why) });
    if (!workspace.isSaved()) push({ role: "ai", text: "This browser is out of room, so the newest changes are only here until you close the page. Export the site as a ZIP to keep them, or delete a project you don't need." });
  };

  const stop = () => {
    abortRef.current?.abort();
  };

  const pickImage = (f: File | undefined) => {
    if (!f || !f.type.startsWith("image/")) return;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      setImage({ name: f.name, url, b64: url.replace(/^data:[^,]+,/, "") });
    };
    reader.readAsDataURL(f);
  };

  const run = async (raw?: string, planned = false) => {
    const text = (raw ?? q).trim();
    if (!text || busy) return;
    const shot = image;
    push({ role: "you", text: shot ? `${text}\n\n(attached: ${shot.name})` : text });
    setQ("");
    setImage(null);
    setBusy(true);
    usage.record("prompts");

    const tidy = unembed(workspace.get().files);
    if (Object.keys(tidy).length) workspace.writeFiles(tidy);

    if (MAKE_ASK.test(text)) {
      orderPictures([], "");
      if (waiting(workspace.get().files).length) {
        const ctl = new AbortController();
        abortRef.current = ctl;
        await makePictures(ctl.signal);
        if (ctl.signal.aborted) push({ role: "sys", text: "Stopped. The pictures already made stay in the site." });
        setBusy(false);
        if (abortRef.current === ctl) abortRef.current = null;
        return;
      }
    }

    if (text === TEST_ASK) {
      const ctl = new AbortController();
      abortRef.current = ctl;
      const url = connectors.isEnabled("ollama") ? connectors.configOf("ollama")["baseUrl"] : null;
      const opts = { system: brain.get().systemPrompt, signal: ctl.signal, onProgress: setProgress };
      try {
        await testAndFix(text, ctl.signal, url ? { ollama: url, model: models.activeTag() ?? "qwen2.5-coder:14b", opts } : null);
      } catch (e) {
        if (!ctl.signal.aborted) push({ role: "ai", text: `The test found problems (above), but the AI engine didn't answer to fix them (${e instanceof Error ? e.message : "error"}).` });
      }
      setProgress(null);
      if (ctl.signal.aborted) push({ role: "sys", text: "Stopped." });
      setBusy(false);
      if (abortRef.current === ctl) abortRef.current = null;
      return;
    }

    // Slash commands are always handled locally.
    if (text.startsWith("/")) {
      const lines = slashReply(text);
      stream(
        lines ?? [
          `Unknown command "${text.split(" ")[0]}". Try /scaffold or just describe a change.`,
        ],
      );
      return;
    }

    const ollama = connectors.isEnabled("ollama") ? connectors.configOf("ollama")["baseUrl"] : null;
    if (!ollama) {
      // No local AI: deterministic offline rule engine.
      ruleEngine(
        text,
        shot
          ? "Screenshots need the AI engine on your drive; I made the change from your words only."
          : undefined,
      );
      return;
    }

    const ctl = new AbortController();
    abortRef.current = ctl;
    const l = driveLink.get();
    const job = (l.mode === "local" || l.mode === "remote") && l.base
      ? leadJob(l.base, { kind: "build", title: text, meta: { project: workspace.get().project, chat: chat.id } }, () => ctl.abort())
      : null;
    let reply = "";
    const closeJob = (state: "done" | "failed" | "stopped", error = "") => {
      const w = workspace.get();
      job?.close(state, { error, ...(reply ? { meta: { reply: reply.slice(0, 1500) }, project: { name: w.project, files: w.files } } : {}) });
    };
    try {
      const b = brain.get();
      let model = models.activeTag() ?? "qwen2.5-coder:14b";
      let context: string | undefined;

      if (shot) {
        const vision = models.get().live.find((t) => VISION_RE.test(t) && !overLimit(t));
        if (vision) {
          push({ role: "ai", text: `Looking at your screenshot with ${vision}…` });
          context = await describeImage(ollama, vision, shot.b64, ctl.signal).catch(
            () => undefined,
          );
        } else {
          push({
            role: "ai",
            text: "To read screenshots, install **Llama 3.2 Vision 11B** in Settings → AI models. Going from your words for now.",
          });
        }
      }

      if (b.smartRoute) {
        // Smart routing (opt-in): a live dispatcher picks a specialist model and
        // may chain reason→build. Slower (extra model calls), higher quality.
        const orchestrate = await permissions.request("orchestrate");
        if (orchestrate) {
          const health = await pingOllama(ollama);
          if (health.ok) models.syncLive(health.models);
          const installed = health.models.length ? health.models : model ? [model] : [];
          const plan = await dispatch(
            text,
            installed,
            (mm, p) => quickChat(ollama, mm, p, undefined, ctl.signal),
            {
              allowChain: b.chain,
              routerModel: b.routerModel || null,
              byName: b.routeByName,
            },
          );
          const { kind, steps } = plan;
          const build = steps.find((st) => st.role === "build");
          const reason = steps.find((st) => st.role === "reason");
          if (build) model = build.model;
          if (plan.routed && plan.router) {
            const how = plan.byName ? "named" : kind;
            push({ role: "ai", text: `Router (${plan.router}) → ${how} · ${model}` });
          }
          if (reason) {
            push({ role: "ai", text: `Reasoning with ${reason.model}…` });
            const planText = await quickChat(
              ollama,
              reason.model,
              `Task: ${text}\nGive a short, concrete plan (max 6 bullet points) for implementing this in a small static web app.`,
              undefined,
              ctl.signal,
            ).catch(() => undefined);
            context =
              [context && `Screenshot brief:\n${context}`, planText].filter(Boolean).join("\n\n") ||
              undefined;
          }
        }
      }

      // The manager: works out what the site needs and hands out the work.
      const now = workspace.get().files;
      const big = isBig(text, now);
      const known = `${Object.values(codeOnly(now)).join(" ")} ${msgs.filter((x) => x.role === "you").map((x) => x.text).join(" ")}`;
      let brief: Brief | null = null;
      if (wantsBrief(text, now)) {
        const planning = (who: string) => {
          setDoing(`${who} is planning the work`);
          job?.step(`Planning the work with ${who}`);
        };
        const { peers } = driveLink.get();
        const peer = claudePeer(peers, big);
        const routes = planned || chat.mem["claude"] || !big || !plansOn() ? [] : cloudRoutes("plan", await cloudCtx(peers, peer !== null));
        let by = "";
        if (routes.length) {
          chat.mem["claude"] = true; // one look per chat: the rest is done here
          const got = await cloudBrief({ routes, peer, text, files: now, seen: context, signal: ctl.signal, ask: askCloud, onTry: (w) => planning(CLOUD_NAME[w]) });
          ({ brief, by } = got);
          if (!brief && !ctl.signal.aborted) push({ role: "ai", text: `${got.missed.map((w) => CLOUD_NAME[w]).join(" and ")} couldn't plan it this time, so ${model} plans it.` });
        }
        if (!brief) planning(model);
        if (!brief && !ctl.signal.aborted) brief = await localBrief({ ollama, model, text, files: now, seen: context, signal: ctl.signal }).catch(() => null);
        setDoing("");
        if (ctl.signal.aborted) throw new Error("stopped");
        if (brief && (brief.tasks.length > 1 || brief.pictures.length)) {
          push({
            role: "ai",
            text: `The plan (${by ? `${by} planned it, your own models do the work` : `planned by ${model}`}):\n${[...brief.tasks.map((t) => `- ${model}: ${t.split(" The manager's notes: ").pop()}`), ...brief.pictures.map((p) => `- RTX 5080: ${p.kind === "video" ? "video" : "picture"} of ${p.alt}`)].join("\n")}`,
          });
        }
      }

      push({ role: "ai", text: `Writing it with ${model}…` });
      setProgress(null);
      const opts: NonNullable<Parameters<typeof generateEdit>[4]> = {
        system: b.systemPrompt,
        signal: ctl.signal,
        onProgress: setProgress,
      };
      // A whole page needs room; the Intel's small models have a small memory.
      if (makerOf(driveLink.get().peers)) opts.maxTokens = 9000;
      if (context) opts.context = context;
      const tasks = brief?.tasks.length ?? 1;
      for (let i = 0; i < tasks; i++) {
        job?.step(tasks > 1 ? `Writing it with ${model} (${i + 1} of ${tasks})` : `Writing it with ${model}`);
        const t = brief ? taskFor(brief, i, text) : { request: text, context: "" };
        const own = { ...opts, strict: Boolean(brief), ...(t.context || context ? { context: [context, t.context].filter(Boolean).join("\n\n") } : {}) };
        const write = () => generateEdit(ollama, model, t.request, codeOnly(workspace.get().files), own);
        try {
          let helper = "";
          const edit = await write()
            .catch((e: unknown) => {
              if (ctl.signal.aborted) throw e;
              return write(); // a slip in the answer, or the PC in charge just changed: ask once more
            })
            .catch(async (e: unknown) => {
              if (ctl.signal.aborted) throw e;
              // Failed twice: one try by Claude or ChatGPT, on the owner's own plan.
              const { where } = whoDoes("local_failed", await cloudCtx(driveLink.get().peers, false));
              if (where !== "claude" && where !== "chatgpt") throw e;
              helper = CLOUD_NAME[where];
              setProgress(null);
              setDoing(`${model} couldn't do this step, so ${helper} is trying`);
              job?.step(`Writing it with ${helper}`);
              return cloudEdit({ who: where, request: t.request, files: workspace.get().files, context: own.context ?? "", system: b.systemPrompt, signal: ctl.signal, ask: askCloud })
                .catch(() => {
                  throw e;
                })
                .finally(() => setDoing(""));
            });
          if (ctl.signal.aborted) throw new Error("stopped");
          setProgress(null);
          apply(edit.files, helper ? `${edit.message}\n\n${helper} wrote this step, because ${model} couldn't.` : edit.message);
          reply = edit.message || "Done.";
        } catch (e) {
          if (!i || ctl.signal.aborted) throw e;
          setProgress(null);
          push({ role: "ai", text: `Skipped task ${i + 1} (${brief!.tasks[i]}): the answer couldn't be used. Ask for it again and I'll retry.` });
        }
        orderPictures(brief?.pictures ?? [], brief?.about ?? "");
      }

      const issues = await testAndFix(text, ctl.signal, { ollama, model, opts: { ...opts, strict: Boolean(brief) } }, (t) => job?.step(t), { brief, known: `${known} ${text} ${context ?? ""}` });
      if (ctl.signal.aborted) throw new Error("stopped");
      await makePictures(ctl.signal, (t) => job?.step(t));
      if (ctl.signal.aborted) throw new Error("stopped");
      closeJob("done", issues.length ? `${issues.length} problem${issues.length > 1 ? "s" : ""} left to fix.` : "");
      setBusy(false);
    } catch (e) {
      setProgress(null);
      setChecking(false);
      setDoing("");
      closeJob(ctl.signal.aborted ? "stopped" : "failed", ctl.signal.aborted ? "" : "The AI engine didn't answer.");
      if (ctl.signal.aborted) {
        push({ role: "sys", text: reply ? "Stopped. What was finished stays; Undo takes it back." : "Stopped. Nothing was changed." });
        setBusy(false);
        return;
      }
      ruleEngine(
        text,
        `The AI engine didn't answer (${e instanceof Error ? e.message : "error"}), so I used the offline rule engine.`,
      );
    } finally {
      if (abortRef.current === ctl) abortRef.current = null;
    }
  };

  // Requests handed over from Create ("make a landing page…") start here automatically.
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const first = buildHandoff.take();
    if (first) void runRef.current(first.prompt, first.planned);
    return buildHandoff.onSend(() => {
      const p = buildHandoff.take();
      if (p) void runRef.current(p.prompt, p.planned);
    });
  }, []);

  const fresh = msgs.length <= 1 && !busy;
  const pickable = m.live.filter((t) => !overLimit(t) && !VISION_RE.test(t) && !/embed/i.test(t));

  return (
    <div className="og-glass flex h-full min-h-0 min-w-0 flex-col overflow-y-auto">
      <style>{CHAT_CSS}</style>

      {/* Header */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/35 px-3 py-2.5">
        <div className="flex min-w-0 flex-1 basis-[12rem] items-center gap-2.5">
          <span className="relative shrink-0">
            <span
              className="og-gradient absolute -inset-[2px] rounded-full opacity-80 blur-[1px]"
              aria-hidden
            />
            <img
              src="/og-bot-logo-128.webp"
              alt=""
              className="relative h-9 w-9 rounded-full border border-background bg-background object-cover"
            />
            <span
              className={cn(
                "absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-background",
                busy
                  ? "animate-pulse bg-warning"
                  : activeTag && m.live.length
                    ? "bg-success"
                    : "bg-muted-foreground",
              )}
              aria-hidden
            />
          </span>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-brand text-sm font-semibold tracking-wide text-foreground">
                OG BOT
              </span>
              <span className="og-eyebrow !text-[9px] !tracking-[0.2em] text-primary">builder</span>
            </div>
            {newProject === null ? (
              <select
                aria-label="Project"
                value={ws.project}
                onChange={(e) =>
                  e.target.value === "__new" ? setNewProject("") : workspace.open(e.target.value)
                }
                className="mt-1 min-h-11 w-full min-w-0 max-w-[18rem] truncate rounded-lg border border-border/70 bg-background/40 px-2 py-1.5 text-xs font-medium text-foreground hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {workspace.projectNames().map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
                <option value="__new">+ New project…</option>
              </select>
            ) : (
              <form
                className="mt-1 flex min-w-0 flex-wrap items-center gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  const n = newProject.trim().replace(/[^\w.-]/g, "-");
                  if (n) workspace.create(n);
                  setNewProject(null);
                }}
              >
                <input
                  autoFocus
                  aria-label="New project name"
                  value={newProject}
                  onChange={(e) => setNewProject(e.target.value)}
                  placeholder="project-name"
                  className="min-h-11 min-w-0 flex-1 basis-[8rem] rounded-lg border border-border bg-background px-2 py-1.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
                <button type="submit" aria-label="Create project" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-primary hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  <Plus className="h-4 w-4" aria-hidden />
                </button>
                <button
                  type="button"
                  aria-label="Cancel"
                  onClick={() => setNewProject(null)}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </form>
            )}
          </div>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <label
            className="og-hairline flex min-w-0 max-w-full items-center gap-1.5 rounded-xl bg-background/40 px-2.5 py-1 font-mono text-xs text-muted-foreground"
            title="Model OG BOT writes with (14B max)"
          >
            <Cpu className="h-4 w-4 shrink-0 text-primary" aria-hidden />
            {pickable.length ? (
              <select
                aria-label="Model"
                value={activeTag ?? ""}
                onChange={(e) => models.setActive(e.target.value)}
                className="min-h-11 min-w-0 max-w-[12rem] truncate rounded bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {!pickable.includes(activeTag ?? "") && activeTag && (
                  <option value={activeTag}>{activeTag}</option>
                )}
                {pickable.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            ) : (
              <span className="min-w-0 truncate py-2">{m.live.length ? activeTag : "offline"}</span>
            )}
          </label>
          {!fresh && (
            <button
              onClick={() => newChat("build", { project: ws.project })}
              title="New chat (the project keeps its files)"
              aria-label="New chat"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border/70 text-muted-foreground transition hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Plus className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="min-h-[100px] min-w-0 flex-1 overflow-y-auto px-3 py-4 sm:px-4">
        {fresh ? (
          <div className="og-fade mx-auto flex max-w-lg flex-col items-center pt-2 text-center sm:pt-4">
            <div className="relative mb-4">
              <span
                className="og-gradient absolute inset-0 rounded-full opacity-40 blur-2xl"
                aria-hidden
              />
              <img
                src="/og-bot-logo-128.webp"
                alt=""
                className="relative h-16 w-16 rounded-full border border-border object-cover"
              />
            </div>
            <p className="og-eyebrow mb-1 max-w-full [overflow-wrap:anywhere]">OFFLINE FORGE · {ws.project}</p>
            <h2 className="font-brand text-xl font-semibold text-foreground">
              What shall we build?
            </h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Describe it in your own words, or attach a screenshot of a look you like. Every change
              can be viewed and undone.
            </p>
            <div role="group" aria-label="Quick build ideas" className="mt-5 grid w-full grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2 text-left">
              {SUGGESTIONS.slice(0, 6).map(([label, ask]) => (
                <button
                  key={label}
                  onClick={() => void run(ask)}
                  className="og-hairline group flex min-h-[60px] min-w-0 flex-col items-start gap-1.5 rounded-xl bg-card/50 px-3 py-3 text-left text-sm leading-snug text-foreground/90 transition hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary [overflow-wrap:anywhere]"
                >
                  <Sparkles className="h-3.5 w-3.5 text-primary transition group-hover:scale-110" />
                  {label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="mx-auto min-w-0 max-w-3xl space-y-4 [overflow-wrap:anywhere]">
            {msgs.map((msg, i) =>
              msg.role === "sys" ? (
                <div key={i} className="og-fade flex items-center gap-3 px-2">
                  <span className="h-px flex-1 bg-gradient-to-r from-transparent to-border" />
                  <span className="max-w-[80%] text-center text-[11px] text-muted-foreground">
                    {msg.text}
                  </span>
                  <span className="h-px flex-1 bg-gradient-to-l from-transparent to-border" />
                </div>
              ) : msg.role === "you" ? (
                <div key={i} className="og-fade flex justify-end">
                  <div className="og-gradient min-w-0 max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-sm px-3 py-3 text-sm leading-relaxed text-primary-foreground shadow-lg shadow-primary/20 [overflow-wrap:anywhere] sm:px-4">
                    {msg.text}
                  </div>
                </div>
              ) : (
                <div
                  key={i}
                  className={cn(
                    "og-fade flex items-start gap-2.5",
                    msgs[i - 1]?.role === "ai" && "-mt-2.5",
                  )}
                >
                  {msgs[i - 1]?.role === "ai" ? (
                    <span className="w-7 shrink-0" aria-hidden />
                  ) : (
                    <img
                      src="/og-bot-logo-128.webp"
                      alt=""
                      className="mt-0.5 h-7 w-7 shrink-0 rounded-full border border-border object-cover"
                    />
                  )}
                  <div className="min-w-0 max-w-[88%]">
                    {msgs[i - 1]?.role !== "ai" && (
                      <div className="og-eyebrow mb-1 !text-[9px]">OG BOT</div>
                    )}
                    <div className="og-hairline min-w-0 rounded-2xl rounded-tl-sm bg-card/70 px-3 py-3 text-sm leading-relaxed text-foreground [overflow-wrap:anywhere] sm:px-4">
                      <Md text={msg.text} />
                      {(msg.edit || msg.editTrimmed) && (
                        <EditCard msg={msg} onUndo={() => undo(i)} />
                      )}
                    </div>
                  </div>
                </div>
              ),
            )}
            {busy && (
              <div className="og-fade flex items-start gap-2.5">
                <img
                  src="/og-bot-logo-128.webp"
                  alt=""
                  className="mt-0.5 h-7 w-7 shrink-0 rounded-full border border-border object-cover"
                />
                <div className="og-hairline min-w-0 rounded-2xl rounded-tl-sm bg-card/70 px-3 py-3 [overflow-wrap:anywhere] sm:px-4">
                  <span className="og-typing">
                    <i />
                    <i />
                    <i />
                  </span>
                  {checking && !progress && (
                    <span
                      className="ml-2 font-mono text-[11px] text-muted-foreground"
                      aria-live="polite"
                    >
                      testing the site like a visitor…
                    </span>
                  )}
                  {doing && !checking && !progress && (
                    <span className="ml-2 font-mono text-[11px] text-muted-foreground" aria-live="polite">
                      {doing}…
                    </span>
                  )}
                  {progress && progress.chars > 0 && (
                    <span
                      className="ml-2 font-mono text-[11px] text-muted-foreground"
                      aria-live="polite"
                    >
                      writing ·{" "}
                      {progress.chars < 1000
                        ? progress.chars
                        : `${(progress.chars / 1000).toFixed(1)}k`}{" "}
                      chars
                      {progress.tokPerSec ? ` · ${progress.tokPerSec} tok/s` : ""}
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        <div ref={end} />
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-border/60 bg-card/30 px-3 pb-3 pt-2">
        {!fresh && (
          <div role="group" aria-label="Quick edit ideas" className="mx-auto mb-2 flex w-full min-w-0 max-w-3xl gap-1.5 overflow-x-auto pb-1 [scrollbar-width:thin]">
            {[[TEST_ASK, TEST_ASK] as const, ...SUGGESTIONS].map(([label, ask]) => (
              <button
                key={label}
                onClick={() => void run(ask)}
                disabled={busy}
                className="min-h-11 shrink-0 rounded-xl border border-border/70 bg-background/40 px-3 py-2 text-xs font-medium text-muted-foreground transition hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset disabled:opacity-40"
              >
                {label}
              </button>
            ))}
          </div>
        )}
        <div
          role="group"
          aria-label="Message composer"
          className="og-hairline mx-auto w-full min-w-0 max-w-3xl rounded-2xl bg-background/60 p-2 shadow-2xl shadow-black/40 transition focus-within:ring-1 focus-within:ring-primary/45 focus-within:shadow-primary/20"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            pickImage(e.dataTransfer.files[0]);
          }}
        >
          {image && (
            <div className="mb-2 flex min-w-0 items-center gap-2 rounded-xl border border-border/60 bg-card/40 p-2">
              <img
                src={image.url}
                alt="Attached screenshot"
                className="h-10 w-14 shrink-0 rounded-lg border border-border object-cover"
              />
              <span title={image.name} className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                {image.name}
              </span>
              <button
                aria-label="Remove screenshot"
                onClick={() => setImage(null)}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>
          )}
          <div className="flex min-w-0 items-end gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              aria-label="Attach a screenshot"
              title="Attach a screenshot (make it look like this)"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition hover:border-primary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <ImagePlus className="h-4 w-4" aria-hidden />
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => pickImage(e.target.files?.[0])}
            />
            <textarea
              rows={2}
              aria-label="Message OG BOT"
              className={cn(
                inputCls,
                "max-h-40 min-h-[72px] min-w-0 flex-1 resize-none border-0 bg-transparent px-2 py-2 font-sans text-sm leading-snug focus:border-0 focus:ring-0",
              )}
              placeholder={`Describe a change to ${ws.project}…`}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onPaste={(e) => {
                const f = [...e.clipboardData.files].find((x) => x.type.startsWith("image/"));
                if (f) {
                  e.preventDefault();
                  pickImage(f);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void run();
                }
              }}
            />
            {busy ? (
              <button
                onClick={stop}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-destructive/60 text-destructive transition hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive"
                aria-label="Stop"
              >
                <Square className="h-4 w-4" aria-hidden />
              </button>
            ) : (
              <button
                onClick={() => void run()}
                disabled={!q.trim()}
                className="og-gradient flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-primary-foreground shadow-lg shadow-primary/30 transition hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-40 disabled:shadow-none"
                aria-label="Send"
              >
                <Send className="h-4 w-4" aria-hidden />
              </button>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1 px-1 pt-2 text-[11px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
            <span>Enter to send · Shift + Enter for a new line · paste or drop a screenshot</span>
            <span className="hidden sm:inline">Each edit has View changes and Undo</span>
          </div>
        </div>
      </div>
    </div>
  );
}

const CHAT_CSS = `
.og-scroll-x{scrollbar-width:none}.og-scroll-x::-webkit-scrollbar{display:none}
.og-fade{animation:ogFade .25s ease-out}
@keyframes ogFade{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
.og-typing{display:inline-flex;gap:4px;align-items:center}
.og-typing i{width:6px;height:6px;border-radius:50%;background:var(--og-primary,#3d5afe);display:inline-block;animation:ogBounce 1.2s infinite ease-in-out}
.og-typing i:nth-child(2){animation-delay:.15s}
.og-typing i:nth-child(3){animation-delay:.3s}
@keyframes ogBounce{0%,60%,100%{transform:translateY(0);opacity:.5}30%{transform:translateY(-5px);opacity:1}}
@media(prefers-reduced-motion:reduce){.og-fade,.og-typing i{animation:none}}
`;
