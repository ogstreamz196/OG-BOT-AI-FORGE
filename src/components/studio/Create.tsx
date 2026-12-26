import { useEffect, useRef, useState } from "react";
import {
  Sparkles,
  Image as ImageIcon,
  Music2,
  Clapperboard,
  Wand2,
  Loader2,
  Zap,
  Code2,
  Box,
  MessageSquare,
  Send,
} from "lucide-react";
import { Btn, inputCls } from "./ui";
import { cn } from "@/lib/utils";
import { connectors, useConnectors } from "@/lib/connectors";
import { buildHandoff } from "@/lib/build-handoff";
import { quickChat, pingOllama } from "@/lib/local-ai";
import { pingComfy } from "@/lib/image-gen";
import { models } from "@/lib/models";
import { useGallery } from "@/lib/gallery";
import { CreationImage } from "./CreationImage";
import { RecentJobs } from "./JobHistory";
import {
  classifyCreation,
  creationRouterPrompt,
  parseCreation,
  type CreationKind,
} from "@/lib/creation";
import { Suspense } from "react";
import { screens } from "./screens";
import { DriveSetupButton } from "./DriveSetupButton";
import { openTool } from "@/lib/open-tool";
import { chatRef, currentChat, newChat, useCurrentChat, useIsOpening } from "@/lib/chats";
import { addMessages, Conversation, editMessage, useConversation } from "./CreateChat";
import { askChat, ideaFrom, isQuestion, isYes, MAKE_TOOLS, newMsg, settle, sortMessage, TOOL_KIND, toolsForIdea, toolStates, videoTool, type MakeTool, type Msg } from "@/lib/create-chat";
import { pickRouter } from "@/lib/orchestrator";
import { secondsIn } from "@/lib/media-gen";
import { useJobs } from "@/lib/jobs";
import { beastVerified } from "./BeastMode";
import { isGpuBusy, MACHINE_LABEL, useDriveLink } from "@/lib/drive-link";
import { CLOUD_NAME, cloudCtx, cloudRoutes, smallJob, type CloudRoute } from "@/lib/brain";
import type { CloudWho } from "@/lib/brain-types";
import { askCloud, cloudOn } from "@/lib/cloud-ai";
import { canPlan, planIdea, plannerPeer, plansOn, setPlansOn, STUDIO_LABEL, type Plan } from "@/lib/planner";

const { ImageGen, Music, MusicVideo, VideoGen } = screens;

type Mode = "auto" | "chat" | CreationKind;

const MODES: { id: Mode; label: string; icon: typeof ImageIcon }[] = [
  { id: "auto", label: "Auto", icon: Zap },
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "image", label: "Image", icon: ImageIcon },
  { id: "song", label: "Song", icon: Music2 },
  { id: "video", label: "Video", icon: Clapperboard },
  { id: "build", label: "Website", icon: Code2 },
];

const KIND_LABEL: Record<CreationKind, string> = {
  image: "Image",
  song: "Song",
  video: "Video",
  build: "Website / app",
};
const KIND_ICON: Record<CreationKind, typeof ImageIcon> = {
  image: ImageIcon,
  song: Music2,
  video: Clapperboard,
  build: Code2,
};

const EXAMPLES: { text: string; kind: CreationKind }[] = [
  { text: "a neon samurai in the rain, cinematic", kind: "image" },
  { text: "a lofi beat for late-night coding", kind: "song" },
  { text: "a 60-second synthwave music video about a desert road trip", kind: "video" },
  { text: "a landing page for a coffee brand called OROVA", kind: "build" },
];

const MODE_HINT: Record<Mode, string> = {
  auto: "Auto: OG BOT chats back, or opens the right studio when you ask for one clear thing. Bigger ideas get a plan first.",
  chat: "Chat: ask anything or talk an idea through. OG BOT says which tools it needs.",
  image: "Image: a picture made with ComfyUI on your RTX 5080 (a few seconds each).",
  song: "Song: a full song with singing, or an instrumental, made on your RTX 5080.",
  video: "Video: lyrics, a scene-by-scene storyboard, then renders and a stitch script.",
  build: "Website / app: OG BOT builds it in Build with a live preview.",
};

const TOOL_NAME = (t: MakeTool) => MAKE_TOOLS[t].label;
const STALE_MS = 6 * 3_600_000;
const AI_OFF = "The AI engine is off, so I can't chat right now. Turn on the Intel PC or the Pocket 4 (or press FORGE ON if it's in game mode), then press Try again.";

export function Create({ dev = false }: { /** The D.EV view: plans may use D.EV tools. */ dev?: boolean }) {
  useConnectors(); // re-check the engines when the drive connects (it switches them on)
  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<Mode>("auto");
  const [routed, setRouted] = useState<{
    kind: CreationKind;
    prompt: string;
    byAi: boolean;
    /** A video with a song: Music Video Studio. */
    sung?: boolean;
  } | null>(null);
  const [routing, setRouting] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [llmCount, setLlmCount] = useState<number | null>(null);
  const [comfyOk, setComfyOk] = useState<boolean | null>(null);
  const link = useDriveLink();
  const peers = link.peers ?? [];
  /** Claude or ChatGPT plans the idea when a PC is signed in to it, on the plan the owner already has (kit 1.9.32). */
  const planner = plannerPeer(link.peers);
  const planPeer = canPlan(planner) ? planner : null;
  const [routes, setRoutes] = useState<CloudRoute[]>([]);
  useEffect(() => {
    let live = true;
    void cloudCtx(link.peers, planPeer !== null).then((c) => live && setRoutes(cloudRoutes("plan", c)));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.peers]);
  const [planning, setPlanning] = useState<CloudWho>("claude");
  const [plannedBy, setPlannedBy] = useState<CloudWho>("claude");
  const usage = peers.map((p) => p.status.claude_usage).find((u) => u) ?? null;
  const [usePlans, setUsePlans] = useState(plansOn);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [liveModels, setLiveModels] = useState<string[]>([]);

  // The conversation above the box (the owner, 2026-12-24). It's a saved chat like every tool's.
  const talk = useCurrentChat("chat");
  const opening = useIsOpening(talk);
  const { messages, thinking, opens } = useConversation(talk);
  const rendering = useJobs().find((j) => j.state === "running" && ["image", "song", "video", "print"].includes(j.kind));
  const input = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  // Coming back hours later starts a fresh page; the old talk is in the chat list. One opened from there stays.
  const looked = useRef(false);
  useEffect(() => {
    if (!talk || opening || looked.current) return;
    looked.current = true;
    const last = messages.at(-1);
    if (last && !opens && !thinking && Date.now() - last.at > STALE_MS) newChat("chat");
  }, [talk, opening, messages, thinking, opens]);
  // Picking another conversation in the chat list shows it, whatever studio is open here.
  const shownTalk = talk ? `${talk.key}:${opens}` : "";
  const wasTalk = useRef(shownTalk);
  useEffect(() => {
    if (wasTalk.current && wasTalk.current !== shownTalk) setRouted(null);
    wasTalk.current = shownTalk;
  }, [shownTalk]);

  const ollama = connectors.isEnabled("ollama") ? connectors.configOf("ollama")["baseUrl"] : null;
  const comfyUrl = connectors.configOf("comfyui")["baseUrl"] ?? "http://127.0.0.1:8188";

  useEffect(() => {
    let live = true;
    const look = () => {
      if (ollama)
        void pingOllama(ollama).then((r) => {
          if (!live) return;
          setLlmCount(r.ok ? r.models.length : 0);
          if (r.ok) {
            models.syncLive(r.models);
            setLiveModels(r.models);
          }
        });
      else setLlmCount(0);
      void pingComfy(comfyUrl).then((ok) => live && setComfyOk(ok));
    };
    look();
    // A machine that's starting up answers a little later: keep checking instead of showing "off" for good.
    const t = setInterval(look, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [ollama, comfyUrl]);

  const resolveKind = async (text: string): Promise<{ kind: CreationKind; byAi: boolean }> => {
    if (mode !== "auto" && mode !== "chat") return { kind: mode, byAi: false };
    // Auto: let a local model route when available; fall back to the classifier.
    if (ollama) {
      try {
        const model = models.activeTag() ?? "llama3.2:3b";
        const ask = creationRouterPrompt(text);
        const reply = await smallJob(link, Boolean(rendering) || isGpuBusy(), { kind: "sort", prompt: ask, max_tokens: 400 }, () => quickChat(ollama, model, ask));
        const kind = parseCreation(reply);
        if (kind) return { kind, byAi: true };
      } catch {
        /* fall back */
      }
    }
    return { kind: classifyCreation(text), byAi: false };
  };

  const enhance = async () => {
    if (!ollama || !prompt.trim()) {
      if (!ollama) setNote("Enhance needs the AI engine on your drive.");
      return;
    }
    setEnhancing(true);
    setNote(null);
    try {
      const model = models.activeTag() ?? "llama3.2:3b";
      const ask = `Rewrite this creative request into ONE vivid, detailed line (max 50 words). Output only the line, no quotes or preamble.\nRequest: ${prompt}`;
      const text = await smallJob(link, Boolean(rendering) || isGpuBusy(), { kind: "prompt", prompt: ask, max_tokens: 400 }, () => quickChat(ollama, model, ask));
      const line = text
        .split("\n")
        .map((l) => l.trim())
        .find(Boolean);
      if (line) setPrompt(line.replace(/^["'`]+|["'`]+$/g, ""));
    } catch {
      setNote("Could not enhance right now.");
    } finally {
      setEnhancing(false);
    }
  };

  /** Each idea starts its own chat in the right studio. */
  const start = (kind: Exclude<CreationKind, "build">, text: string, byAi: boolean, go = false, film?: "video" | "musicvideo") => {
    const tool = kind === "video" ? (film ?? videoTool(text)) : kind === "song" ? "music" : "image";
    const long = tool === "musicvideo" ? secondsIn(text) : null;
    newChat(tool, { ...(tool === "musicvideo" ? { themes: text, ...(long ? { duration: long } : {}) } : { prompt: text }), ...(go ? { go } : {}) });
    setRouted({ kind, prompt: text, byAi, ...(tool === "musicvideo" ? { sung: true } : {}) });
  };

  /** Do what Claude or ChatGPT planned: open the studio it chose, with its prompt and model. */
  const runPlan = (p: Plan, go = false) => {
    setPlan(null);
    if (p.model && liveModels.includes(p.model)) models.setActive(p.model);
    if (p.studio === "print") {
      newChat("print3d", { ask: p.prompt });
      openTool("print3d");
      return;
    }
    if (p.studio === "build") {
      setPrompt("");
      buildHandoff.send(p.prompt, true);
      return;
    }
    start(p.studio, p.prompt, true, go);
  };

  const tools = toolStates({ ai: ollama ? (llmCount === null ? null : llmCount > 0) : false, comfy: comfyOk, beast: beastVerified(link) }, dev);

  /** Open a tool with this prompt. `go`: a clear request, so a picture starts by itself. */
  const openMaker = (tool: MakeTool, text: string, go: boolean) => {
    const kind = TOOL_KIND[tool];
    if (!kind) {
      newChat("print3d", { ask: text });
      openTool("print3d");
    } else if (kind === "build") buildHandoff.send(text);
    else start(kind, text, true, go, tool === "video" || tool === "musicvideo" ? tool : undefined);
  };

  /** Talk with OG BOT. It may only open something for one clear request, and only while this page is still showing. */
  const converse = async (text: string, chatMode: boolean, again?: Msg) => {
    if (!talk || opening || thinking) return;
    const chat = talk;
    const read = () => (chat.state["messages"] as Msg[] | undefined) ?? [];
    if (again) chat.set("messages", read().filter((m) => m.id !== again.id));
    else addMessages(chat, newMsg("user", text));
    setPrompt("");
    setRouted(null);
    const all = read();
    const say = (t: string, more: Partial<Msg> = {}) => addMessages(chat, newMsg("assistant", t, more));
    const waiting = all.filter((m) => m.plan?.length).at(-1);
    if (isYes(text) && waiting?.plan?.some((s) => !s.opened)) return say("Press Start on the plan and I'll open the first tool.");

    const sorted = sortMessage(text);
    const idea = ideaFrom(all) || text;
    if (!ollama || llmCount === 0) {
      // The rules still know which tools an idea needs; only the talking needs the AI.
      const plan = sorted.intent === "discuss" ? toolsForIdea(idea).filter((t) => tools.some((x) => x.id === t)).map((tool) => ({ tool, why: "" })) : [];
      return say(plan.length ? `${AI_OFF}\n\nHere are the tools this needs:` : AI_OFF, { failed: true, ...(plan.length ? { plan, idea } : {}) });
    }

    const spare = Boolean(rendering) || isGpuBusy();
    const stop = chatRef<AbortController | null>(chat, "abort", null);
    const ac = (stop.current = new AbortController());
    let late = false;
    const timer = setTimeout(() => ((late = true), ac.abort()), spare ? 180_000 : 90_000);
    chat.set("thinking", spare ? `The graphics card is busy${rendering?.title ? ` with “${rendering.title.slice(0, 60)}”` : ""}, so OG BOT is answering without it. This can take a minute.` : "OG BOT is thinking…");
    try {
      const reply = await askChat(ollama, pickRouter(liveModels) ?? models.activeTag() ?? "llama3.2:3b", all, tools, { spare, signal: ac.signal });
      const from = all.map((m) => Boolean(m.done)).lastIndexOf(true) + 1;
      const asked = all.slice(from).filter((m) => m.role === "assistant" && !m.failed && !m.plan?.length && m.text.includes("?")).length;
      const next = settle(reply, text, sorted, { chatMode, tools, idea: toolsForIdea(idea), asked });
      if (next.do === "say") return say(next.text, next.plan.length ? { plan: next.plan, idea } : {});
      if (!alive.current || currentChat("chat") !== chat) return say("That's one clear thing to make. Press Start when you're ready.", { plan: [{ tool: next.tool, why: "" }], idea: text });
      chat.set("thinking", "");
      say(`Opened ${TOOL_NAME(next.tool)} with your idea.`, { done: true });
      openMaker(next.tool, text, true);
    } catch {
      say(late ? "That took too long, so I stopped waiting. The AI may be busy or still starting." : ac.signal.aborted ? "Stopped." : "The AI engine didn't answer. It may be off or still starting.", { failed: true });
    } finally {
      clearTimeout(timer);
      stop.current = null;
      chat.set("thinking", "");
    }
  };

  /** Start on a plan: open its next tool with the prompt filled in. */
  const startStep = (m: Msg, tool: MakeTool) => {
    if (!talk) return;
    editMessage(talk, m.id, { done: true, plan: (m.plan ?? []).map((s) => (s.tool === tool ? { ...s, opened: true } : s)) });
    openMaker(tool, m.idea || ideaFrom(messages), false);
  };

  const create = async (skipPlan = false) => {
    const text = prompt.trim();
    if (!text || routing || thinking) return;
    // Auto and Chat sort the message first; the other buttons make exactly what they say.
    const sorts = mode === "auto" || mode === "chat";
    const example = EXAMPLES.find((x) => x.text === text)?.kind;
    const sorted = sortMessage(text);
    const canMake = (sorted.tools[0] ?? "image") !== "print3d" || dev;
    const clear = sorts && sorted.intent === "create" && sorted.how === "clear" && canMake;
    const likely = Boolean(example) || (sorted.intent === "create" && canMake);
    // No local AI to ask, but Claude or ChatGPT can: the plan waits for Go, so nothing starts on a guess.
    const forCloud = llmCount === 0 && routes.length > 0 && usePlans && !isQuestion(text) && !(sorted.intent === "chat" && sorted.how === "clear");
    if (!skipPlan && ((mode === "chat" && !clear) || (mode === "auto" && !likely && !forCloud))) return converse(text, mode === "chat");
    setRouting(true);
    setNote(null);
    setPlan(null);
    if (!skipPlan && mode === "auto" && usePlans && routes.length) {
      try {
        const { plan: p, who } = await planIdea({ routes: routes.filter((r) => cloudOn(r.who)), peer: planPeer, idea: text, peers: link.peers, models: liveModels, ask: askCloud, onTry: setPlanning, ...(clear ? { signal: AbortSignal.timeout(60_000) } : {}) });
        setPlannedBy(who);
        setRouting(false);
        // "Make me…" is a clear request: it starts straight away. Anything looser shows the plan first.
        if (!clear) setPlan(p);
        else if (alive.current) runPlan(p, true);
        return;
      } catch (e) {
        setNote((e as Error).name === "TimeoutError" ? "The plan took too long, so OG BOT handled it." : `${(e as Error).message}`);
      }
    }
    if (sorts && !alive.current) return;
    if (clear && sorted.tools[0]) {
      setRouting(false);
      if (messages.length && talk) addMessages(talk, newMsg("user", text), newMsg("assistant", `Opened ${TOOL_NAME(sorted.tools[0])} with your idea.`, { done: true }));
      setPrompt("");
      openMaker(sorted.tools[0], text, true);
      return;
    }
    const { kind, byAi } = example && mode === "auto" ? { kind: example, byAi: false } : sorted.how === "likely" && mode === "auto" && sorted.tools[0] ? { kind: TOOL_KIND[sorted.tools[0]] ?? "image", byAi: false } : await resolveKind(text);
    if (kind === "build") {
      // A website / app: OG BOT builds it in the Build view.
      setRouting(false);
      setPrompt("");
      buildHandoff.send(text);
      return;
    }
    start(kind, text, byAi);
    setRouting(false);
  };

  const ActiveIcon = routed ? KIND_ICON[routed.kind] : Sparkles;
  const recent = useGallery().slice(0, 8);
  const engineText =
    llmCount === null
      ? "Checking the AI engine…"
      : llmCount
        ? `AI engine ready · ${llmCount} model${llmCount > 1 ? "s" : ""}`
        : "AI engine offline: plug in the drive";
  const imageText =
    comfyOk === null
      ? "Checking the image engine…"
      : comfyOk
        ? "Image & video engine ready"
        : "Images and video need the drive docked to the RTX 5080";

  const composer = (
    <div
      className={cn(
        "og-hairline rounded-2xl bg-panel/80 p-3 backdrop-blur",
        !routed && "border border-primary/20 p-4 shadow-2xl shadow-black/40 sm:p-6",
      )}
    >
      <textarea
        ref={input}
        rows={routed ? 2 : 3}
        aria-label="Describe what to create"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void create();
          }
        }}
        placeholder={mode === "chat" ? "Ask OG BOT anything, or talk an idea through…" : "Say hello, or describe an image, a song, a music video or a website…"}
        className={cn(
          inputCls,
          "min-w-0 resize-none border border-border/70 bg-background/30 px-4 py-3 font-sans text-base leading-relaxed focus:border-primary focus:ring-2 focus:ring-primary/25",
        )}
      />
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-wrap gap-1.5" role="radiogroup" aria-label="What to make">
          {MODES.map((m) => {
            const Icon = m.icon;
            return (
              <button
                key={m.id}
                role="radio"
                aria-checked={mode === m.id}
                onClick={() => setMode(m.id)}
                className={cn(
                  "flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary",
                  mode === m.id
                    ? "og-gradient border-transparent text-primary-foreground"
                    : "border-border bg-card text-muted-foreground hover:border-primary",
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                {m.label}
              </button>
            );
          })}
        </div>
        {mode !== "chat" && (<button
          onClick={() => void enhance()}
          disabled={enhancing || !prompt.trim() || !llmCount}
          title={
            llmCount
              ? "Let OG BOT rewrite your idea in more detail"
              : "Needs the AI engine on your drive"
          }
          className="flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs text-primary transition hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-40"
        >
          {enhancing ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Wand2 className="h-3.5 w-3.5" />
          )}
          Enhance
        </button>)}
        <Btn
          onClick={() => void create()}
          disabled={routing || Boolean(thinking) || !prompt.trim()}
          title={!prompt.trim() ? "Type something first" : mode === "chat" ? "Send" : "Make it"}
          className="og-gradient ml-auto min-h-11 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          {routing ? (
            <Loader2 className="mr-1 inline h-4 w-4 animate-spin" />
          ) : mode === "chat" ? (
            <Send className="mr-1 inline h-4 w-4" />
          ) : (
            <Sparkles className="mr-1 inline h-4 w-4" />
          )}
          {mode === "chat" ? "Send" : "Create"}
        </Btn>
      </div>
      <p className="mt-3 text-xs leading-relaxed text-muted-foreground">{MODE_HINT[mode]}</p>
      {routing && mode === "auto" && usePlans && routes.length > 0 && <p role="status" className="mt-3 text-xs text-muted-foreground">{CLOUD_NAME[planning]} is working out the best way to make this…</p>}
      {note && <div role="status" className="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs text-foreground">{note}</div>}
      {usage?.warn && (
        <div role="alert" className="mt-3 flex min-w-0 items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed text-foreground">
          <span aria-hidden="true" className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-warning/15 font-semibold text-warning">!</span>
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <p className="font-semibold">Only {usage.left}% of your Claude {usage.window} limit is left.</p>
            <p className="text-foreground/90">Claude rests until it resets, so nothing costs extra. Your own models plan meanwhile.</p>
            {usage.resets_at && <p className="text-muted-foreground">It resets {new Date(usage.resets_at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}.</p>}
          </div>
        </div>
      )}
      {routes.length > 0 && mode === "auto" && (
        <label className="mt-3 flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-border/70 bg-card/70 p-3 text-xs text-foreground transition hover:border-primary focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-primary">
          <input
            type="checkbox"
            className="h-5 w-5 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            checked={usePlans}
            onChange={(e) => {
              setUsePlans(e.target.checked);
              setPlansOn(e.target.checked);
            }}
          />
          <span className="min-w-0 space-y-1 leading-relaxed">
            <span className="block font-semibold">{routes.map((r, i) => (i ? ` (${CLOUD_NAME[r.who]} if it can't)` : `${CLOUD_NAME[r.who]} plans it`)).join("")}</span>
            <span className="block text-muted-foreground">Picks the studio, model and machine, and sharpens your prompt. Your PCs still do the work. Uses your existing plan. No extra cost.</span>
          </span>
        </label>
      )}
      {plan && (
        <section aria-label={`${CLOUD_NAME[plannedBy]}'s plan`} className="mt-3 min-w-0 space-y-3 rounded-xl border border-primary/40 bg-card/80 p-3 text-sm sm:p-4">
          <div role="status" className="flex min-w-0 items-start gap-3">
            <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
              <Sparkles className="h-5 w-5" />
            </span>
            <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{CLOUD_NAME[plannedBy]}&apos;s plan</p>
              <p className="text-base font-semibold leading-snug text-foreground">{STUDIO_LABEL[plan.studio]}</p>
              {plan.why && <p className="text-xs leading-relaxed text-muted-foreground">{plan.why}</p>}
            </div>
          </div>
          {(plan.machine || plan.model) && (
            <dl aria-label="Proposed machine and model" className="grid min-w-0 gap-2 sm:grid-cols-2">
              {plan.machine && (
                <div className="min-w-0 rounded-lg border border-border/70 bg-background/30 px-3 py-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Machine</dt>
                  <dd className="mt-1 text-xs font-medium leading-relaxed text-foreground">{MACHINE_LABEL[plan.machine]}</dd>
                </div>
              )}
              {plan.model && (
                <div className="min-w-0 rounded-lg border border-border/70 bg-background/30 px-3 py-2">
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Model</dt>
                  <dd className="mt-1 text-xs font-medium leading-relaxed text-foreground [overflow-wrap:anywhere]">{plan.model}</dd>
                </div>
              )}
            </dl>
          )}
          <div className="min-w-0 rounded-lg border border-border/70 bg-background/30 p-3 [overflow-wrap:anywhere]">
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Prompt</p>
            <p className="whitespace-pre-wrap leading-relaxed text-foreground">{plan.prompt}</p>
          </div>
          {plan.steps.length > 0 && (
            <div className="min-w-0 space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Steps</p>
              <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-muted-foreground marker:font-semibold marker:text-primary [overflow-wrap:anywhere]">
                {plan.steps.map((st, i) => (
                  <li key={i}>{st}</li>
                ))}
              </ol>
            </div>
          )}
          <div className="grid min-w-0 grid-cols-1 gap-2 border-t border-border/70 pt-3 sm:flex sm:flex-wrap" role="group" aria-label="Plan actions">
            <Btn className="min-h-11 min-w-0 whitespace-normal text-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" onClick={() => runPlan(plan)}>
              Go: open {STUDIO_LABEL[plan.studio]}
            </Btn>
            <Btn variant="ghost" className="min-h-11 min-w-0 whitespace-normal text-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" onClick={() => void create(true)}>
              Let OG BOT decide
            </Btn>
            <Btn variant="ghost" className="min-h-11 min-w-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" onClick={() => setPlan(null)}>
              Cancel
            </Btn>
          </div>
        </section>
      )}
      {llmCount === 0 && peers.length > 0 && (
        <div role="status" className="mt-4 flex min-w-0 items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed text-foreground/90">
          <span aria-hidden="true" className="relative mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-warning" />
          <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
            <p className="font-semibold text-foreground">OG BOT&apos;s AI isn&apos;t answering yet.</p>
            <p>{peers.map((p) => MACHINE_LABEL[p.id]).join(" and ")}{" "}
              {peers.length > 1 ? "are" : "is"} on
              {peers.every((p) => p.status.forge_off) ? ", but in game mode: press FORGE ON in Settings, Machines." : ". Its AI may still be starting; this checks again every 15 seconds."}</p>
          </div>
        </div>
      )}
      {llmCount === 0 && peers.length === 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-xs leading-relaxed">
          <span className="min-w-0 basis-full break-words text-foreground/90 sm:basis-60 sm:flex-1">
            <b>Turn on a machine to create.</b> Enhance and making things need OG BOT&apos;s AI on
            the Intel PC, the Pocket 4 or the RTX 5080 dock. New computer or old kit? Run the
            1-click setup.
          </span>
          <DriveSetupButton className="min-h-11 max-w-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary" />
          <Btn variant="ghost" className="min-h-11" onClick={() => openTool("setup")}>
            Setup Guide
          </Btn>
        </div>
      )}
    </div>
  );

  if (routed) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-3">
        {composer}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mb-3 flex items-center gap-2 rounded-xl border border-primary/40 bg-primary/5 px-3 py-2 text-xs">
            <ActiveIcon className="h-4 w-4 shrink-0 text-primary" />
            <span className="shrink-0 text-foreground">
              {routed.byAi ? "OG BOT picked" : "Making a"}{" "}
              <span className="font-semibold text-primary">{KIND_LABEL[routed.kind]}</span>
            </span>
            <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
              · “{routed.prompt}”
            </span>
            <button
              onClick={() => setRouted(null)}
              className="ml-auto shrink-0 text-primary hover:underline"
            >
              {messages.length ? "Back to chat" : "New creation"}
            </button>
          </div>
          <Suspense
            fallback={
              <p className="p-6 text-center text-xs text-muted-foreground">Opening the studio…</p>
            }
          >
            {routed.kind === "image" && (
              <ImageGen />
            )}
            {routed.kind === "song" && <Music />}
            {routed.kind === "video" && (
              routed.sung ? <MusicVideo /> : <VideoGen />
            )}
          </Suspense>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="mx-auto flex max-w-5xl flex-col gap-5 px-1 pb-8 pt-5 sm:gap-6 sm:px-5 sm:pt-10">
        {!messages.length && <div className="border-l-2 border-primary/60 pl-4 sm:pl-6">
          <p className="og-eyebrow mb-2">OFFLINE FORGE · Create</p>
          <h1 className="font-brand text-3xl font-semibold leading-tight tracking-tight text-foreground sm:text-4xl">
            What will you create?
          </h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground sm:text-base">
            Chat it through, or ask for one thing and OG BOT opens the right studio.
          </p>
        </div>}
        {messages.length > 0 && (
          <Conversation
            messages={messages}
            thinking={thinking}
            tools={tools}
            onStart={startStep}
            onChange={() => {
              setMode("chat");
              setPrompt("");
              setNote("Say what to change, for example “no music” or “add a poster”.");
              input.current?.focus();
            }}
            onRetry={(m) => {
              const q = messages.filter((x) => x.role === "user").at(-1);
              if (q) void converse(q.text, true, m);
            }}
            onStop={() => talk && chatRef<AbortController | null>(talk, "abort", null).current?.abort()}
            onNew={() => {
              newChat("chat");
              setNote(null);
              input.current?.focus();
            }}
          />
        )}
        {composer}
        <div role="status" className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
          <span
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-xl border bg-card/40 px-3 py-3 leading-relaxed",
              llmCount ? "border-success/50 text-success" : "border-border text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                llmCount ? "bg-success" : "bg-muted-foreground",
              )}
              aria-hidden
            />
            {engineText}
          </span>
          <span
            className={cn(
              "flex min-w-0 items-center gap-2 rounded-xl border bg-card/40 px-3 py-3 leading-relaxed",
              comfyOk ? "border-success/50 text-success" : "border-border text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                comfyOk ? "bg-success" : "bg-muted-foreground",
              )}
              aria-hidden
            />
            {imageText}
          </span>
        </div>

        <button
          onClick={() => openTool("print3d")}
          className="og-hairline flex min-h-16 items-center gap-4 rounded-xl bg-card/60 p-4 text-left transition hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Box className="h-4 w-4" aria-hidden />
          </span>
          <span>
            <span className="block text-sm font-semibold text-foreground">Print 3D</span>
            <span className="block text-xs text-muted-foreground">Turn a photo into a 3D printer file. New models need beast mode.</span>
          </span>
        </button>

        <RecentJobs />

        <section aria-label="Ideas to try">
          <p className="og-eyebrow mb-2">Try one</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {EXAMPLES.map((ex) => {
              const Icon = KIND_ICON[ex.kind];
              return (
                <button
                  key={ex.text}
                  onClick={() => {
                    setPrompt(ex.text);
                    setMode("auto");
                  }}
                  className="og-hairline group flex min-h-20 min-w-0 items-start gap-3 rounded-xl bg-card/60 p-4 text-left transition hover:bg-primary/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary transition group-hover:scale-105">
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-2 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
                      {KIND_LABEL[ex.kind]}
                      {comfyOk === false && (ex.kind === "image" || ex.kind === "video") && (
                        <span className="rounded border border-warning/50 px-1 text-[9px] text-warning">
                          needs GPU dock
                        </span>
                      )}
                    </span>
                    <span className="break-words text-sm leading-relaxed text-foreground/90">{ex.text}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {recent.length > 0 && (
          <section aria-label="Recent creations">
            <p className="og-eyebrow mb-2">Recent creations</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {recent.map((c) => (
                <button
                  key={c.id}
                  onClick={() =>
                    start(c.kind, c.prompt, false)
                  }
                  className="og-hairline group overflow-hidden rounded-xl bg-card text-left"
                  title={c.prompt}
                >
                  <CreationImage
                    creation={c}
                    className="aspect-square w-full object-cover transition group-hover:scale-105"
                  />
                  <span className="block truncate px-2 py-1.5 text-[11px] text-muted-foreground">
                    {c.prompt}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
