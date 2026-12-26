import { newJobId, useJobs } from "@/lib/jobs";
import { chatRef, defineTool, plainTool, useChatState, type LiveChat } from "@/lib/chats";
import { ChatFrame } from "./ChatFrame";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Sparkles,
  Wand2,
  Dice5,
  Download,
  Copy,
  RefreshCw,
  Loader2,
  ImageOff,
  Settings2,
  Trash2,
  Film,
  CheckCircle2,
  CircleAlert,
  LayoutTemplate,
} from "lucide-react";
import { Panel, Btn, Bar, inputCls } from "./ui";
import getComfyModels from "../../../scripts/get-comfy-models.bat?raw";
import { saveText } from "@/lib/drive-setup";
import { cn } from "@/lib/utils";
import { usage } from "@/lib/usage";
import { creationUrl, gallery, useGallery } from "@/lib/gallery";
import { CreationDownload, CreationImage } from "./CreationImage";
import { fetchFor, isGpuBusy, MACHINE_LABEL, machineOf, prepareEngine, setGpuBusy, shareTarget, useDriveLink, type DriveStatus } from "@/lib/drive-link";
import { workspace } from "@/lib/workspace";
import { wrapBlock } from "@/lib/web-blocks";
import { connectors } from "@/lib/connectors";
import { models } from "@/lib/models";
import { quickChat } from "@/lib/local-ai";
import { smallJob, WAITS, whoDoes } from "@/lib/brain";
import { imageQueueBody, sendToQueue } from "@/lib/print3d";
import { QueueList, useJobQueue } from "./QueueList";
import {
  STYLE_PRESETS,
  ASPECTS,
  SAMPLERS,
  SCHEDULERS,
  styleById,
  aspectById,
  randomSeed,
  txt2imgWorkflow,
  viewUrl,
  queueComfy,
  pingComfy,
  planEngines,
  RTX5080_PICKS,
  fetchCheckpoints,
  fetchFluxComponents,
  isFlux2,
  fetchInventory,
  modelReadiness,
  enhanceInstruction,
  cleanEnhanced,
  type GenOpts,
  type Arch,
  type FluxComponents,
  type FluxDiscovery,
  type FamilyCheck,
  type EngineChoice,
} from "@/lib/image-gen";
import type { Creation } from "@/lib/gallery";
import { comfyOffNote, watchRender, type RenderStatus } from "@/lib/comfy-progress";
import { useBeastMode } from "./BeastMode";
import {
  fetchVideoCapability,
  svdAnimateWorkflow,
  DEFAULT_VIDEO,
  type VideoCapability,
} from "@/lib/video-gen";

const EXAMPLE = "a lone astronaut watching two moons rise over a desert";
const KEPT = ["prompt", "styleId", "aspectId", "checkpoint", "arch", "flux", "engineId", "zimage", "weightDtype", "byHand", "steps", "cfg", "sampler", "scheduler", "seed", "lockSeed", "batch", "negative", "made", "thumb", "job"];
defineTool(
  "image",
  plainTool(
    KEPT,
    (s) => {
      const prompt = String(s["prompt"] ?? "").trim();
      const made = (s["made"] ?? []) as Creation[];
      return made.length || s["job"] || (prompt && prompt !== EXAMPLE) ? { title: prompt || "Picture", thumb: String(s["thumb"] ?? "") } : null;
    },
    (s) => s["busy"] === true,
  ),
);

/** A tiny picture of a creation, for the chat list. */
async function tiny(c: Creation): Promise<string> {
  const bmp = await createImageBitmap(await (await fetch(creationUrl(c))).blob());
  const k = 96 / Math.max(bmp.width, bmp.height);
  const t = document.createElement("canvas");
  t.width = Math.max(1, Math.round(bmp.width * k));
  t.height = Math.max(1, Math.round(bmp.height * k));
  t.getContext("2d")!.drawImage(bmp, 0, 0, t.width, t.height);
  bmp.close();
  return t.toDataURL("image/jpeg", 0.6);
}

export const ImageGen = () => <ChatFrame tool="image">{(chat) => <ImageDesk chat={chat} />}</ChatFrame>;

function ImageDesk({ chat }: { chat: LiveChat }) {
  const [prompt, setPrompt] = useChatState(chat, "prompt", EXAMPLE);
  const [styleId, setStyleId] = useChatState(chat, "styleId", "cinematic");
  const [aspectId, setAspectId] = useChatState(chat, "aspectId", "16:9");
  const [checkpoint, setCheckpoint] = useChatState(chat, "checkpoint", "");
  const [checkpoints, setCheckpoints] = useState<string[]>([]);
  const [arch, setArch] = useChatState<Arch>(chat, "arch", "sdxl");
  const [flux, setFlux] = useChatState<FluxComponents | null>(chat, "flux", null);
  const [fluxDisco, setFluxDisco] = useState<FluxDiscovery | null>(null);
  const [videoCap, setVideoCap] = useState<VideoCapability | null>(null);
  const [families, setFamilies] = useState<FamilyCheck[] | null>(null);
  const [plan, setPlan] = useState<EngineChoice[]>([]);
  const [engineId, setEngineId] = useChatState<string | null>(chat, "engineId", null);
  const [zimage, setZimage] = useChatState<EngineChoice["zimage"] | null>(chat, "zimage", null);
  const [weightDtype, setWeightDtype] = useChatState<"default" | "fp8_e4m3fn">(chat, "weightDtype", "default");
  const [scanning, setScanning] = useState(false);
  const [scannedAt, setScannedAt] = useState<number | null>(null);
  const [render, setRender] = useChatState<RenderStatus | null>(chat, "render", null);
  const [byHand, setByHand] = useChatState(chat, "byHand", false);
  const pickedByHand = useRef(byHand);
  pickedByHand.current = byHand;
  /** The pictures made in this chat, newest first. */
  const [made, setMade] = useChatState<Creation[]>(chat, "made", []);
  const [job, setJob] = useChatState<{ id: string; opts: GenOpts } | null>(chat, "job", null);
  const [showAll, setShowAll] = useState(false);
  const beast = useBeastMode();
  const [siteNote, setSiteNote] = useState<string | null>(null);
  const drive = useDriveLink();
  // Opening Image Studio hands the GPU to the image engine before the first render.
  useEffect(() => void prepareEngine("image"), [drive.base]);
  const [steps, setSteps] = useChatState(chat, "steps", 32);
  const [cfg, setCfg] = useChatState(chat, "cfg", 6.5);
  const [sampler, setSampler] = useChatState(chat, "sampler", "dpmpp_2m");
  const [scheduler, setScheduler] = useChatState(chat, "scheduler", "karras");
  const [seed, setSeed] = useChatState(chat, "seed", () => randomSeed());
  const [lockSeed, setLockSeed] = useChatState(chat, "lockSeed", false);
  const [batch, setBatch] = useChatState(chat, "batch", 1);
  const [negative, setNegative] = useChatState(chat, "negative", "");
  const [advanced, setAdvanced] = useState(false);

  const [comfyOk, setComfyOk] = useState<boolean | null>(null);
  const [busy, setBusy] = useChatState(chat, "busy", false);
  const [elapsed, setElapsed] = useChatState(chat, "elapsed", 0);
  const [status, setStatus] = useChatState<string | null>(chat, "status", null);
  const [err, setErr] = useChatState<string | null>(chat, "err", null);
  const [enhancing, setEnhancing] = useState(false);
  const everything = useGallery().filter((c) => c.kind === "image");
  const inChat = made.length > 0 && !showAll;
  const shots = inChat ? made : everything;
  const abortRef = chatRef<AbortController | null>(chat, "abort", null);
  const keepMade = (list: Creation[]) => {
    setMade((m) => [...list, ...m].slice(0, 200));
    const pic = list.find((c) => c.kind === "image");
    if (pic) void tiny(pic).then((t) => chat.set("thumb", t)).catch(() => {});
  };
  // A picture that finished after the studio was closed: the computer has it, so it joins this chat.
  const allJobs = useJobs();
  const cardBusy = isGpuBusy() || allJobs.some((j) => j.state === "running" && j.machine === "pocket" && j.kind !== "build");
  const ended = allJobs.find((j) => j.id === job?.id && j.state !== "running");
  useEffect(() => {
    if (!ended || !job || abortRef.current) return;
    setJob(null);
    const files = ended.files.filter((f) => /\.(png|jpe?g|webp)$/i.test(f.filename));
    if (files.length) keepMade(gallery.add(files.map((img) => ({ kind: "image" as const, url: viewUrl(comfyUrl, img), img, prompt: job.opts.prompt, seed: job.opts.seed, opts: job.opts }))));
    else if (ended.error) setErr(ended.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended?.id]);

  const comfyUrl = connectors.configOf("comfyui")["baseUrl"] ?? "http://127.0.0.1:8188";
  const ollamaUrl = connectors.isEnabled("ollama")
    ? connectors.configOf("ollama")["baseUrl"]
    : null;

  /** Apply one engine's files and tuned settings. */
  const applyChoice = useCallback((c: EngineChoice) => {
    setEngineId(c.id);
    setArch(c.arch);
    setSteps(c.steps);
    setCfg(c.cfg);
    setSampler(c.sampler);
    setScheduler(c.scheduler);
    setWeightDtype(c.weightDtype ?? "default");
    if (c.checkpoint) setCheckpoint(c.checkpoint);
    if (c.flux) setFlux(c.flux);
    if (c.zimage) setZimage(c.zimage);
  }, []);

  const hwRef = useRef({ beast, vramGb: drive.status?.hardware?.vram_gb ?? null });
  hwRef.current = { beast, vramGb: drive.status?.hardware?.vram_gb ?? null };

  const connect = useCallback(async () => {
    setScanning(true);
    const ok = await pingComfy(comfyUrl);
    setComfyOk(ok);
    if (!ok) setScanning(false);
    if (ok) {
      const [list, disco, vcap, inv] = await Promise.all([
        fetchCheckpoints(comfyUrl),
        fetchFluxComponents(comfyUrl),
        fetchVideoCapability(comfyUrl),
        fetchInventory(comfyUrl),
      ]);
      const fam = modelReadiness(inv);
      setFamilies(fam);
      // Rank what's installed for this hardware and use the best, unless you picked one.
      const ranked = planEngines(inv, hwRef.current);
      setPlan(ranked);
      setScannedAt(Date.now());
      setScanning(false);
      setEngineId((cur) => {
        const keep = pickedByHand.current && ranked.find((c) => c.id === cur);
        const choice = keep || ranked[0];
        if (choice && choice.id !== cur) queueMicrotask(() => applyChoice(choice));
        return cur;
      });
      // Start on an engine that can actually render.
      setArch((a) =>
        fam.find((f) => f.id === a)?.ready
          ? a
          : fam.find((f) => f.supported && f.ready)?.id === "flux"
            ? "flux"
            : a,
      );
      setCheckpoints(list);
      setCheckpoint((c) => c || list[0] || "");
      setFluxDisco(disco);
      if (disco.suggested) setFlux((f) => f ?? disco.suggested);
      setVideoCap(vcap);
    }
  }, [comfyUrl, applyChoice]);

  useEffect(() => {
    void connect();
  }, [connect]);

  // ComfyUI is off: read the drive's own report and keep checking, so it connects by itself
  // once ComfyUI is back (kit 1.8.2 restarts it after a crash).
  const [liveStatus, setLiveStatus] = useState<DriveStatus | null>(null);
  const driveBase = drive.mode === "local" || drive.mode === "remote" ? drive.base : null;
  useEffect(() => {
    if (comfyOk !== false) return;
    let stop = false;
    const tick = async () => {
      if (driveBase) {
        try {
          const r = await fetch(`${driveBase}/og/status`);
          if (r.ok && !stop) setLiveStatus((await r.json()) as DriveStatus);
        } catch {
          /* the machine is off */
        }
      }
      if (!stop) void connect();
    };
    const t = window.setInterval(() => void tick(), 10_000);
    void tick();
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [comfyOk, driveBase, connect]);
  const offStatus = liveStatus ?? drive.status ?? null;
  const offNote = comfyOffNote(
    offStatus,
    drive.mode === "local" ? "this computer" : offStatus ? MACHINE_LABEL[machineOf(offStatus.hardware)] : "the Pocket 4",
  );
  // Docking or undocking changes the best order: rescan.
  useEffect(() => {
    if (comfyOk) void connect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beast]);
  // Images made on any device live on the drive too.
  useEffect(() => {
    void gallery.syncFromDrive();
  }, [drive.mode, drive.base]);

  /** Put an image into the site being built (embedded, so it works anywhere). */
  const useInSite = async (shot: Creation) => {
    setSiteNote("Adding to your site…");
    try {
      const blob = await (await fetch(creationUrl(shot))).blob();
      const dataUrl = await new Promise<string>((ok, bad) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => bad(r.error);
        r.readAsDataURL(blob);
      });
      const alt = shot.prompt.replace(/"/g, "&quot;").slice(0, 120);
      const html = workspace.get().files["index.html"] ?? "";
      const block = wrapBlock(
        "image",
        `<section class="og-sec"><img src="${dataUrl}" alt="${alt}" style="width:100%;height:auto;border-radius:16px;display:block"></section>`,
      );
      workspace.writeFile("index.html", `${html}\n${block}`);
      setSiteNote("Added to the end of your site. Open Build to move it (Layout tab).");
    } catch {
      setSiteNote("Couldn't load that image (is the image engine on?).");
    }
  };

  // Picking a style loads its tuned cfg/steps defaults.
  const applyStyle = (id: string) => {
    setStyleId(id);
    const choice = plan.find((c) => c.id === engineId);
    // Flux, Z-Image and fast distilled models keep their own tuned steps.
    if (arch !== "sdxl" || choice?.speed === "fast") return;
    const s = styleById(id);
    setSteps(s.steps);
    setCfg(s.cfg);
  };

  // Switching architecture loads sampler/step defaults that suit it.
  const applyArch = (a: Arch) => {
    setArch(a);
    if (a === "flux") {
      setSteps(20);
      setCfg(3.5); // drives FluxGuidance
      setSampler("euler");
      setScheduler("simple");
    } else {
      const s = styleById(styleId);
      setSteps(s.steps);
      setCfg(s.cfg);
      setSampler("dpmpp_2m");
      setScheduler("karras");
    }
  };

  const enhance = async () => {
    if (!ollamaUrl) {
      setErr("Enable Ollama (Connectors) so the AI can enrich your prompt.");
      return;
    }
    setEnhancing(true);
    setErr(null);
    try {
      const model = models.activeTag() ?? "llama3.2:3b";
      const ask = enhanceInstruction(prompt, styleId);
      const text = await smallJob(drive, cardBusy, { kind: "prompt", prompt: ask, max_tokens: 400 }, () => quickChat(ollamaUrl, model, ask));
      const cleaned = cleanEnhanced(text);
      if (cleaned) setPrompt(cleaned);
    } catch (e) {
      setErr(`Could not enhance (${e instanceof Error ? e.message : "error"}).`);
    } finally {
      setEnhancing(false);
    }
  };

  const buildOpts = (useSeed: number): GenOpts => {
    const a = aspectById(aspectId);
    const base: GenOpts = {
      prompt,
      styleId,
      negative,
      checkpoint,
      width: a.width,
      height: a.height,
      steps,
      cfg,
      sampler,
      scheduler,
      seed: useSeed,
      batch,
      arch,
    };
    if (arch === "flux" && flux) base.flux = flux;
    if (arch === "zimage" && zimage) base.zimage = zimage;
    if (arch !== "sdxl") base.weightDtype = weightDtype;
    return base;
  };

  const generate = async (opts: GenOpts) => {
    if (busy) return;
    setBusy(true);
    setErr(null);
    setStatus(null);
    setRender({ phase: "sending", text: "Sending to ComfyUI", elapsedMs: 0 });
    setElapsed(0);
    const ac = new AbortController();
    abortRef.current = ac;
    const t0 = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - t0) / 1000), 500);
    try {
      const graph = txt2imgWorkflow(opts);
      const id = newJobId();
      setJob({ id, opts });
      const q = await queueComfy(comfyUrl, graph, { id, kind: "image", title: opts.prompt, chat: chat.id });
      if (!q.ok || !q.promptId) throw new Error(q.message || "ComfyUI did not accept the job");
      setGpuBusy(true);
      const res = await watchRender(comfyUrl, q.promptId, {
        graph,
        signal: ac.signal,
        onStatus: setRender,
        driveBase: drive.mode === "local" || drive.mode === "remote" ? drive.base : null,
      }).finally(() => setGpuBusy(false));
      if (res.cancelled) {
        setStatus("Stopped.");
        return;
      }
      if (res.error) throw new Error(res.error);
      const images = res.images;
      keepMade(gallery.add(
        images.map((img) => ({
          kind: "image" as const,
          url: viewUrl(comfyUrl, img),
          img,
          prompt: opts.prompt,
          seed: opts.seed,
          opts,
        })),
      ));
      usage.record("images");
      setStatus(null);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setErr(e instanceof Error ? e.message : "Generation failed");
    } finally {
      clearInterval(timer);
      setBusy(false);
      setRender(null);
      setJob(null);
      abortRef.current = null;
    }
  };

  const run = () => {
    if (arch === "flux" && !flux) {
      setErr("Flux needs a UNET, T5 + CLIP-L, and a VAE installed in ComfyUI.");
      return;
    }
    if (arch === "zimage" && !zimage) {
      setErr("Z-Image Turbo needs its three files on the drive (see Image models on your drive).");
      return;
    }
    const useSeed = lockSeed ? seed : randomSeed();
    if (!lockSeed) setSeed(useSeed);
    void generate(buildOpts(useSeed));
  };

  // No card: the picture can wait in the job list, and joins this chat when it's made.
  const queue = useJobQueue();
  const [queueBusy, setQueueBusy] = useState(false);
  const waits = comfyOk === false && whoDoes("media", { docked: beast }).where === "wait" && queue.home !== null;
  const queueIt = async () => {
    if (!queue.home || queueBusy) return;
    setQueueBusy(true);
    setErr(null);
    try {
      const useSeed = lockSeed ? seed : randomSeed();
      if (!lockSeed) setSeed(useSeed);
      const opts = buildOpts(useSeed);
      // Nothing chosen in this chat yet: the RTX 5080's best engine (Z-Image Turbo, its files are the workflow's defaults).
      if (arch === "sdxl" ? !checkpoint : arch === "flux" && !flux) Object.assign(opts, { arch: "zimage", weightDtype: "default", steps: 8, cfg: 1, sampler: "res_multistep", scheduler: "simple" } satisfies Partial<GenOpts>);
      const session = newJobId();
      queue.add(await sendToQueue(queue.home.base, imageQueueBody({ title: prompt, graph: txt2imgWorkflow(opts), session }), fetchFor(queue.home)));
      setJob({ id: session, opts });
      setStatus(`It's in the job list. ${WAITS}. You can close this.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "It couldn't be put in the job list.");
    } finally {
      setQueueBusy(false);
    }
  };

  // A clear request from Create ("make me a picture of…") starts by itself, once, as soon as the best engine is picked.
  const [go, setGo] = useChatState(chat, "go", false);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!go || !chat.state["go"] || comfyOk === null || scanning || busy) return;
    if (comfyOk && !scannedAt) return;
    const best = plan[0];
    if (comfyOk && best && !pickedByHand.current && engineId !== best.id) return;
    setGo(false);
    if (comfyOk && best) setTimeout(() => runRef.current(), 0);
    else setErr(comfyOk ? "Not started: no picture model is installed yet." : waits ? `Not started: the RTX 5080 isn't docked. Put it in the job list and it's made as soon as it is.` : "Not started: the image engine is off. Your idea is filled in, so press Generate once it's on.");
  }, [go, waits, setGo, setErr, chat, comfyOk, scanning, busy, scannedAt, plan, engineId]);

  const vary = (shot: Creation) => {
    if (!shot.opts) return;
    const s = randomSeed();
    setSeed(s);
    void generate({ ...shot.opts, seed: s, batch: 1 });
  };

  const reuseSeed = (shot: Creation) => {
    setSeed(shot.seed);
    setLockSeed(true);
  };

  const animate = async (shot: Creation) => {
    if (busy || !shot.opts || !videoCap?.svd) return;
    setBusy(true);
    setErr(null);
    setStatus("Animating (SVD)…");
    setElapsed(0);
    const ac = new AbortController();
    abortRef.current = ac;
    const t0 = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - t0) / 1000), 200);
    try {
      const v = { ...DEFAULT_VIDEO };
      if (videoCap.suggestedCheckpoint) v.svdCheckpoint = videoCap.suggestedCheckpoint;
      const graph = svdAnimateWorkflow(shot.opts, v);
      const q = await queueComfy(comfyUrl, graph, { id: newJobId(), kind: "video", title: shot.prompt, chat: chat.id });
      if (!q.ok || !q.promptId) throw new Error(q.message || "ComfyUI rejected the job");
      setStatus(null);
      setGpuBusy(true);
      const res = await watchRender(comfyUrl, q.promptId, {
        graph,
        signal: ac.signal,
        onStatus: setRender,
        driveBase: drive.mode === "local" || drive.mode === "remote" ? drive.base : null,
      }).finally(() => setGpuBusy(false));
      if (res.cancelled) return;
      if (res.error) throw new Error(res.error);
      const outs = res.images;
      keepMade(gallery.add(
        outs.map((img) => ({
          kind: "video" as const,
          url: viewUrl(comfyUrl, img),
          img,
          prompt: shot.prompt,
          seed: shot.seed,
        })),
      ));
      usage.record("images");
      setStatus(null);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        setErr(e instanceof Error ? e.message : "Animation failed");
      setStatus(null);
    } finally {
      clearInterval(timer);
      setBusy(false);
      setRender(null);
      abortRef.current = null;
    }
  };

  const copyWorkflow = async () => {
    const graph = txt2imgWorkflow(buildOpts(seed));
    try {
      await navigator.clipboard.writeText(JSON.stringify(graph, null, 2));
      setStatus("Workflow JSON copied — paste into ComfyUI (Load).");
      setTimeout(() => setStatus(null), 3000);
    } catch {
      setErr("Clipboard unavailable.");
    }
  };

  return (
    <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
      <Panel
        title="Image Studio"
        right={
          <span className="flex items-center gap-2">
            <span
              className={cn(
                "font-mono text-[10px]",
                comfyOk ? "text-primary" : comfyOk === false ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {comfyOk ? `ready · ${beast ? "Beast mode" : "no RTX 5080"}` : comfyOk === false ? "offline" : "checking…"}
            </span>
            <button
              onClick={() => void connect()}
              disabled={scanning || busy}
              aria-label="Refresh: rescan the drive for models"
              title="Rescan the drive for models"
              className="flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-primary hover:text-foreground disabled:opacity-40"
            >
              <RefreshCw className={cn("h-3 w-3", scanning && "animate-spin")} />
              Refresh
            </button>
          </span>
        }
      >
        <div className="space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="text-xs text-muted-foreground">Prompt</label>
              <button
                onClick={() => void enhance()}
                disabled={enhancing || !prompt.trim()}
                className="flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px] text-primary transition hover:border-primary disabled:opacity-40"
              >
                {enhancing ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Wand2 className="h-3 w-3" />
                )}
                Enhance with AI
              </button>
            </div>
            <textarea
              rows={3}
              className={cn(inputCls, "resize-y leading-relaxed")}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the image…"
            />
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between">
              <label className="block text-[10px] uppercase tracking-widest text-muted-foreground">Engine</label>
              <span className="text-[10px] text-muted-foreground">
                {scanning ? "Scanning the drive…" : scannedAt ? `Best first for ${beast ? "Beast mode (RTX 5080)" : "this machine (no RTX 5080)"}` : ""}
              </span>
            </div>
            {plan.length === 0 ? (
              <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-[11px]">
                {comfyOk ? "No complete image model found on the drive yet. See Image models on your drive below." : "Connect the image engine to see your models."}
              </p>
            ) : (
              <div role="radiogroup" aria-label="Engine" className="space-y-1.5">
                {plan.map((c, i) => (
                  <button
                    key={c.id}
                    role="radio"
                    aria-checked={engineId === c.id}
                    onClick={() => {
                      pickedByHand.current = true;
                      setByHand(true);
                      applyChoice(c);
                    }}
                    className={cn(
                      "w-full rounded-lg border px-3 py-2 text-left transition",
                      engineId === c.id ? "border-primary bg-primary/15" : "border-border bg-card hover:border-primary/60",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">{c.label}</span>
                      {i === 0 && <span className="rounded bg-primary/20 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-primary">best</span>}
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[9px] font-semibold uppercase",
                          c.speed === "fast" ? "bg-success/15 text-success" : c.speed === "medium" ? "bg-warning/15 text-warning" : "bg-destructive/15 text-destructive",
                        )}
                      >
                        {c.speed}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                      {c.note} · {c.steps} steps{c.weightDtype === "fp8_e4m3fn" ? " · 8-bit" : ""}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {families && (
            <details
              className="rounded-lg border border-border bg-card p-2 text-xs"
              open={!families.find((f) => f.id === arch)?.ready}
            >
              <summary className="cursor-pointer text-muted-foreground">
                Image models on your drive
              </summary>
              <ul className="mt-2 space-y-2">
                {families.map((f) => (
                  <li key={f.id}>
                    <div className="flex items-center gap-1.5 font-semibold">
                      {f.ready ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-success" />
                      ) : (
                        <CircleAlert className="h-3.5 w-3.5 text-warning" />
                      )}
                      {f.label}
                      <span className="font-normal text-muted-foreground">
                        {f.ready
                          ? f.supported
                            ? "ready"
                            : "installed · rendering it here is coming; use SDXL or Flux for now"
                          : "missing files"}
                      </span>
                    </div>
                    {!f.ready && (
                      <ul className="mt-1 space-y-0.5 pl-5 text-[11px] text-muted-foreground">
                        {f.missing.map((x) => (
                          <li key={x.file}>
                            <span className="font-mono text-foreground">{x.file}</span> →{" "}
                            <span className="font-mono">ComfyUI\models\{x.folder}\</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
              </ul>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Btn onClick={() => saveText("GET-IMAGE-MODELS.bat", getComfyModels)}>
                  Get these files (1 click)
                </Btn>
                <span className="flex-1 text-[11px] text-muted-foreground">
                  Double-click it on the laptop with the drive in: it finds ComfyUI on the drive and
                  downloads each missing file into the right folder (skips what you have, resumes if
                  cut off). Then press Refresh.
                </span>
              </div>
              <div className="mt-3 border-t border-border pt-2">
                <p className="mb-1 font-semibold text-foreground">Best for your RTX 5080 (16 GB)</p>
                <ol className="list-decimal space-y-1 pl-4 text-[11px] text-muted-foreground">
                  {RTX5080_PICKS.map((r) => (
                    <li key={r.name}>
                      <span className="text-foreground">{r.name}</span>: {r.why} <span className="font-mono">({r.files})</span>
                    </li>
                  ))}
                </ol>
              </div>
            </details>
          )}

          <div>
            <label className="mb-1 block text-[10px] uppercase tracking-widest text-muted-foreground">
              Style
            </label>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
              {STYLE_PRESETS.map((s) => (
                <button
                  key={s.id}
                  onClick={() => applyStyle(s.id)}
                  className={cn(
                    "truncate rounded-lg border px-2 py-1.5 text-left text-[11px] transition",
                    styleId === s.id
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border bg-card text-muted-foreground hover:border-primary",
                  )}
                >
                  {s.name}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[10px] uppercase tracking-widest text-muted-foreground">
              Aspect ratio
            </label>
            <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-7">
              {ASPECTS.map((a) => {
                const r = a.width / a.height;
                return (
                  <button
                    key={a.id}
                    onClick={() => setAspectId(a.id)}
                    title={`${a.label} · ${a.width}×${a.height}`}
                    aria-label={`${a.id} ${a.label}`}
                    className={cn(
                      "flex flex-col items-center gap-1 rounded-lg border px-1 py-1.5 font-mono text-[10px] transition",
                      aspectId === a.id
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-card text-muted-foreground hover:border-primary",
                    )}
                  >
                    <span className="flex h-5 items-center" aria-hidden>
                      <span
                        className="block rounded-[2px] border border-current"
                        style={{ width: r >= 1 ? 20 : 20 * r, height: r >= 1 ? 20 / r : 20 }}
                      />
                    </span>
                    {a.id}
                  </button>
                );
              })}
            </div>
          </div>

          {arch === "sdxl" && checkpoints.length > 0 && (
            <label className="block text-xs text-muted-foreground">
              Model checkpoint
              <select
                className={cn(inputCls, "mt-1")}
                value={checkpoint}
                onChange={(e) => setCheckpoint(e.target.value)}
              >
                {checkpoints.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
          )}

          {arch === "flux" && fluxDisco?.suggested && flux && !isFlux2(flux.unet) && (
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  ["UNET", "unet", fluxDisco.unets],
                  ["VAE", "vae", fluxDisco.vaes],
                  ["T5 CLIP", "clipT5", fluxDisco.clips],
                  ["CLIP-L", "clipL", fluxDisco.clips],
                ] as const
              ).map(([label, key, list]) => (
                <label key={key} className="block text-[11px] text-muted-foreground">
                  {label}
                  <select
                    className={cn(inputCls, "mt-1")}
                    value={flux[key]}
                    onChange={(e) => setFlux({ ...flux, [key]: e.target.value })}
                  >
                    {list.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          )}

          {(arch === "flux" || arch === "zimage") && (
            <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
              <input
                type="checkbox"
                checked={weightDtype === "fp8_e4m3fn"}
                onChange={(e) => setWeightDtype(e.target.checked ? "fp8_e4m3fn" : "default")}
              />
              Load in 8-bit (half the GPU memory; keep on for full-size Flux on 16 GB)
            </label>
          )}

          <div className="flex items-center gap-2">
            <label className="flex flex-1 items-center gap-2 text-xs text-muted-foreground">
              Batch
              <input
                type="number"
                min={1}
                max={8}
                value={batch}
                onChange={(e) => setBatch(Math.max(1, Math.min(8, +e.target.value || 1)))}
                className={cn(inputCls, "w-16")}
              />
            </label>
            <button
              onClick={() => setAdvanced((a) => !a)}
              className="flex items-center gap-1 rounded border border-border px-2 py-1.5 text-[11px] text-muted-foreground hover:border-primary hover:text-primary"
            >
              <Settings2 className="h-3 w-3" />
              Advanced
            </button>
          </div>

          {advanced && (
            <div className="space-y-2 rounded-lg border border-border bg-card/50 p-2">
              <label className="block text-xs text-muted-foreground">
                Steps: {steps}
                <input
                  type="range"
                  min={10}
                  max={60}
                  value={steps}
                  onChange={(e) => setSteps(+e.target.value)}
                  className="w-full accent-primary"
                />
              </label>
              <label className="block text-xs text-muted-foreground">
                CFG (prompt strength): {cfg}
                <input
                  type="range"
                  min={1}
                  max={15}
                  step={0.5}
                  value={cfg}
                  onChange={(e) => setCfg(+e.target.value)}
                  className="w-full accent-primary"
                />
              </label>
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-xs text-muted-foreground">
                  Sampler
                  <select
                    className={cn(inputCls, "mt-1")}
                    value={sampler}
                    onChange={(e) => setSampler(e.target.value)}
                  >
                    {SAMPLERS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs text-muted-foreground">
                  Scheduler
                  <select
                    className={cn(inputCls, "mt-1")}
                    value={scheduler}
                    onChange={(e) => setScheduler(e.target.value)}
                  >
                    {SCHEDULERS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block text-xs text-muted-foreground">
                Negative prompt (extra)
                <input
                  className={cn(inputCls, "mt-1")}
                  value={negative}
                  onChange={(e) => setNegative(e.target.value)}
                  placeholder="things to avoid…"
                />
              </label>
              <div className="flex items-center gap-2">
                <label className="flex flex-1 items-center gap-1 text-xs text-muted-foreground">
                  Seed
                  <input
                    type="number"
                    value={seed}
                    onChange={(e) => setSeed(+e.target.value || 0)}
                    className={cn(inputCls, "flex-1")}
                  />
                </label>
                <button
                  onClick={() => setSeed(randomSeed())}
                  title="Randomize"
                  className="rounded border border-border p-2 text-muted-foreground hover:border-primary hover:text-primary"
                >
                  <Dice5 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setLockSeed((l) => !l)}
                  className={cn(
                    "rounded border px-2 py-1.5 text-[11px]",
                    lockSeed
                      ? "border-primary bg-primary/15 text-primary"
                      : "border-border text-muted-foreground",
                  )}
                >
                  {lockSeed ? "Locked" : "Lock"}
                </button>
              </div>
            </div>
          )}

          {comfyOk ? (
            busy ? (
              <RenderPanel status={render} elapsed={elapsed} onStop={() => abortRef.current?.abort()} sharing={Boolean(shareTarget(drive))} />
            ) : (
              <Btn onClick={run} className="w-full">
                <Sparkles className="mr-1 inline h-4 w-4" />
                Generate {batch > 1 ? `${batch} images` : "image"}
              </Btn>
            )
          ) : (
            <div className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs text-muted-foreground">
              <p className="text-foreground">{offNote.title}</p>
              <p>{offNote.body}</p>
              {offNote.retry && (
                <p className="flex items-center gap-1">
                  <RefreshCw className="h-3 w-3 animate-spin" /> Checking again every 10 seconds.
                </p>
              )}
              {waits && (
                <>
                  <Btn onClick={() => void queueIt()} disabled={queueBusy || !prompt.trim()} className="min-h-11 w-full">
                    {queueBusy ? "Putting it in the job list…" : "Put it in the job list"}
                  </Btn>
                  <p>{WAITS}. You can close this.</p>
                </>
              )}
              <div className="flex gap-2">
                <Btn variant="ghost" onClick={() => void connect()}>
                  <RefreshCw className="mr-1 inline h-3 w-3" /> Retry
                </Btn>
                <Btn variant="ghost" onClick={() => void copyWorkflow()}>
                  <Copy className="mr-1 inline h-3 w-3" /> Copy workflow
                </Btn>
              </div>
            </div>
          )}
          <QueueList queue={queue} jobs={queue.jobs.filter((j) => j.kind === "image")} onError={setErr} />
          {status && !busy && <div className="font-mono text-[11px] text-primary">{status}</div>}
          {err && <div className="font-mono text-[11px] text-destructive">{err}</div>}
        </div>
      </Panel>

      <Panel
        title={inChat ? "In this chat" : "All pictures"}
        right={
          shots.length > 0 && (
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-muted-foreground">{shots.length}</span>
              {made.length > 0 && (
                <button onClick={() => setShowAll((a) => !a)} className="rounded border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:border-primary hover:text-foreground">
                  {inChat ? "Show all" : "Only this chat"}
                </button>
              )}
              {!inChat && (
                <button
                  onClick={() => gallery.clear()}
                  className="rounded border border-border px-2 py-0.5 text-[10px] text-muted-foreground hover:border-destructive hover:text-destructive"
                >
                  Clear
                </button>
              )}
            </div>
          )
        }
      >
        {siteNote && (
          <p className="mb-2 text-[11px] text-primary" role="status">
            {siteNote}
          </p>
        )}
        {shots.length === 0 ? (
          <div className="flex h-full min-h-[240px] flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
            <ImageOff className="h-8 w-8 opacity-40" />
            <p>Your generated images appear here.</p>
            <p className="text-xs">
              Pick a style, write a prompt (or hit{" "}
              <span className="text-primary">Enhance with AI</span>), then Generate.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shots.map((shot) => (
              <figure
                key={shot.id}
                className="group relative overflow-hidden rounded-xl border border-border bg-card"
              >
                <CreationImage creation={shot} className="aspect-square w-full object-cover" />
                {shot.kind === "video" && (
                  <span className="absolute left-2 top-2 flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[9px] font-semibold text-white">
                    <Film className="h-3 w-3" /> clip
                  </span>
                )}
                <figcaption className="absolute inset-x-0 bottom-0 flex flex-col gap-1 bg-gradient-to-t from-black/85 to-transparent p-2 transition sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                  <p className="line-clamp-2 text-[10px] text-white/90">{shot.prompt}</p>
                  <div className="flex items-center gap-1">
                    <CreationDownload creation={shot} className="rounded bg-white/15 p-1.5 text-white hover:bg-white/30">
                      <Download className="h-3.5 w-3.5" />
                    </CreationDownload>
                    {shot.opts && shot.kind === "image" && (
                      <button
                        onClick={() => vary(shot)}
                        title="Make a variation"
                        className="rounded bg-white/15 p-1.5 text-white hover:bg-white/30"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {shot.opts && shot.kind === "image" && videoCap?.svd && (
                      <button
                        onClick={() => void animate(shot)}
                        disabled={busy}
                        title="Animate into a clip (SVD)"
                        className="rounded bg-white/15 p-1.5 text-white hover:bg-white/30 disabled:opacity-40"
                      >
                        <Film className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {shot.kind === "image" && (
                      <button
                        onClick={() => void useInSite(shot)}
                        title="Use in my site"
                        className="rounded bg-white/15 p-1.5 text-white hover:bg-white/30"
                      >
                        <LayoutTemplate className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      onClick={() => reuseSeed(shot)}
                      title="Reuse this seed"
                      className="rounded bg-white/15 p-1.5 text-white hover:bg-white/30"
                    >
                      <Dice5 className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => (gallery.remove(shot.id), setMade((m) => m.filter((c) => c.id !== shot.id)))}
                      title="Delete"
                      className="rounded bg-white/15 p-1.5 text-white hover:bg-destructive/60"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                    <span className="ml-auto font-mono text-[9px] text-white/60">#{shot.seed}</span>
                  </div>
                </figcaption>
              </figure>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}


const STAGES: { id: string; label: string; phases: RenderStatus["phase"][] }[] = [
  { id: "q", label: "Queued", phases: ["sending", "queued"] },
  { id: "l", label: "Loading", phases: ["loading", "prompt"] },
  { id: "r", label: "Rendering", phases: ["sampling"] },
  { id: "s", label: "Saving", phases: ["decoding", "saving", "done"] },
];

const fmt = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
};

/** Live render status: which stage, real step progress, time so far, time left, Stop. */
export function RenderPanel({ status, elapsed, onStop, sharing = false }: { status: RenderStatus | null; elapsed: number; onStop: () => void; sharing?: boolean }) {
  const phase = status?.phase ?? "sending";
  const current = STAGES.findIndex((st) => st.phases.includes(phase));
  const pct = status?.steps ? Math.round(((status.step ?? 0) / status.steps) * 100) : null;
  return (
    <div className="og-hairline space-y-2 rounded-xl bg-card/60 p-3" role="status" aria-live="polite">
      <ol className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide">
        {STAGES.map((st, i) => (
          <li key={st.id} className="flex flex-1 items-center gap-1">
            <span
              className={cn(
                "h-1.5 flex-1 rounded-full",
                i < current ? "bg-success" : i === current ? "og-gradient animate-pulse" : "bg-muted",
              )}
              aria-hidden
            />
            <span className={cn(i === current ? "text-foreground" : "text-muted-foreground")}>{st.label}</span>
          </li>
        ))}
      </ol>
      {pct != null ? (
        <div className="h-2 overflow-hidden rounded-full bg-muted">
          <div className="og-gradient h-full transition-all duration-500" style={{ width: `${pct}%` }} />
        </div>
      ) : (
        <div className="relative h-2 overflow-hidden rounded-full bg-muted">
          <div className="og-gradient absolute inset-y-0 w-1/3 animate-[ogslide_1.4s_ease-in-out_infinite] rounded-full" />
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="min-w-0 text-[11px] text-foreground">{status?.text ?? "Sending to ComfyUI"}</span>
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
          {fmt(elapsed * 1000)}
          {status?.etaMs != null && status.etaMs > 0 ? ` · ~${fmt(status.etaMs)} left` : ""}
        </span>
      </div>
      <div className="flex items-center justify-end gap-2">
        {sharing && <span className="mr-auto text-[10px] text-muted-foreground">Chat and code run on the Intel PC meanwhile.</span>}
        <Btn variant="ghost" onClick={onStop}>
          Stop
        </Btn>
      </div>
    </div>
  );
}
