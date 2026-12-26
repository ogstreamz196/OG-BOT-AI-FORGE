import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { chatRef, defineTool, newChat, squash, unsquash, useChatState, type Kept, type LiveChat } from "@/lib/chats";
import { CheckCircle2, ImagePlus, Loader2, OctagonX, TriangleAlert, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { prepareEngine, setGpuBusy, useDriveLink, type DriveLink, type Peer } from "@/lib/drive-link";
import { cancelRender } from "@/lib/comfy-progress";
import { queueComfy, randomSeed, viewUrl } from "@/lib/image-gen";
import { supabase } from "@/lib/supabase";
import { leadJob, newJobId, stopJob, useJobs, type LeadJob } from "@/lib/jobs";
import { openTool } from "@/lib/open-tool";
import {
  checkModel,
  comfyCanPrint,
  waitForComfy,
  queueBody,
  sendToQueue,
  listQueue,
  cancelQueued,
  retryQueued,
  queueLine,
  type QueuedJob,
  cutoutWorkflow,
  editPrompt,
  editWorkflow,
  findPrint,
  frameViews,
  getSetup,
  maskBox,
  meshyModel,
  MESHY_CREDITS,
  nodeFiles,
  looksWrong,
  MATCH_LOW,
  outOfMemory,
  PRINTERS,
  makeModel,
  type MakeBody,
  printFile,
  shapeWorkflow,
  startSetup,
  touchesEdge,
  VIEWS,
  waitComfy,
  type Box,
  type OutFile,
  type PrinterId,
  type PrintReport,
  type PrintSetup,
  type ViewId,
} from "@/lib/print3d";
import { canDraw, drawFrom, drawnPlan, drawSteps, isCar, lookAt, planSides, sameObject, sizesFor, type ObjectLook } from "@/lib/object-look";
import { crop, trimBars, zoomTo } from "@/lib/photo-tidy";
import { compareOutline, readShape, readStl, type PhotoView, type Quarter, type Shape } from "@/lib/print-style";
import { beastVerified } from "./BeastMode";
import { ChatFrame } from "./ChatFrame";
import type { SavedLook } from "./PrintStyle";
import { Btn, inputCls, Panel } from "./ui";

const PrintStyle = lazy(() => import("./PrintStyle").then((m) => ({ default: m.PrintStyle })));
const PRINTER_KEY = "og-print-printer";
const savedPrinter = (): PrinterId => {
  try {
    const p = localStorage.getItem(PRINTER_KEY);
    if (PRINTERS.some((x) => x.id === p)) return p as PrinterId;
  } catch {
    // storage is off: the usual printer
  }
  return "h3c";
};

/** `was` is the photo as it was added, when words have changed it. */
type Photo = { canvas: HTMLCanvasElement; url: string; file: Blob; was?: Photo };
const IDEAS = ["Make it sharp and clean, remove blur and glare", "Remove everything around the object", "Make thin parts thicker and sturdier"];
type Photos = Partial<Record<ViewId, Photo>>;
type Model = { comfy: OutFile } | { url: string };
type Result = { id: string; report: PrintReport; shape: Shape | null; views: PhotoView[]; front: Quarter; match: number | null; printer: PrinterId; session?: string | undefined; stl?: Blob };
type Cut = { masks: HTMLCanvasElement[]; boxes: Box[]; notes: string[]; views: PhotoView[] };

/** The photo zoomed in on the object, so it's sharp and whatever stands next to it stays out. */
const closeUp = (c: HTMLCanvasElement, seen: ObjectLook | null, i: number) => crop(c, zoomTo(seen?.boxes?.[i], c.width, c.height));

async function loadPhoto(file: Blob, max = 3072): Promise<Photo> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * s);
  canvas.height = Math.round(bmp.height * s);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const photo = trimBars(canvas); // a screenshot of a photo: the black bars go
  // Kept as added, so a chat opened later has the same photo; only a huge file is packed smaller.
  const small = file.size > 12_000_000 ? await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.95)) : null;
  return { canvas: photo, url: photo.toDataURL("image/jpeg", 0.8), file: small ?? file };
}

/** A tiny picture of the front photo, so the job is easy to spot in the history. */
function thumb(c: HTMLCanvasElement): string {
  const k = 96 / Math.max(c.width, c.height);
  const t = document.createElement("canvas");
  t.width = Math.max(1, Math.round(c.width * k));
  t.height = Math.max(1, Math.round(c.height * k));
  t.getContext("2d")!.drawImage(c, 0, 0, t.width, t.height);
  return t.toDataURL("image/jpeg", 0.6);
}

async function upload(comfy: string, canvas: HTMLCanvasElement, name: string): Promise<string> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("That photo couldn't be read.");
  // The owner, 24 Dec: "The photo didn't reach the graphics card's computer" over the internet link. A dropped
  // connection or a ComfyUI that's still starting gets two more tries; the last failure names the real reason.
  let why = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 4000 * attempt));
    const form = new FormData();
    form.append("image", blob, name);
    form.append("overwrite", "true");
    try {
      const r = await fetch(`${comfy}/upload/image`, { method: "POST", body: form });
      if (r.ok) {
        const d = (await r.json()) as { name: string; subfolder?: string };
        return d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
      }
      const said = (await r.json().catch(() => null)) as { error?: string } | null;
      why = `${r.status}${said?.error ? `: ${said.error}` : ""}`;
      if (r.status === 401 || r.status === 403) break; // signed out: trying again won't help
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") throw e;
      why = `no answer (${(e as Error).message})`;
    }
  }
  throw new Error(`The photo (${Math.round(blob.size / 1024)} KB) didn't reach the graphics card's computer after 3 tries [${why}].`);
}

/** Cut the object out of its photo and place it on black, framed for Pixal3D. */
function cutOut(photo: HTMLCanvasElement, mask: HTMLCanvasElement, f: { scale: number; dx: number; dy: number }): HTMLCanvasElement {
  const cut = document.createElement("canvas");
  cut.width = photo.width;
  cut.height = photo.height;
  const c = cut.getContext("2d")!;
  c.drawImage(photo, 0, 0);
  const px = c.getImageData(0, 0, cut.width, cut.height);
  const m = mask.getContext("2d")!.getImageData(0, 0, cut.width, cut.height).data;
  for (let i = 0; i < m.length; i += 4) px.data[i + 3] = m[i]!;
  c.putImageData(px, 0, 0);
  const out = document.createElement("canvas");
  out.width = out.height = 1024;
  const o = out.getContext("2d")!;
  o.fillStyle = "#000";
  o.fillRect(0, 0, 1024, 1024);
  o.imageSmoothingQuality = "high";
  o.drawImage(cut, f.dx, f.dy, cut.width * f.scale, cut.height * f.scale);
  return out;
}

/** The object alone, small, to hold the finished model against (outline and colours). */
function cutView(photo: HTMLCanvasElement, mask: HTMLCanvasElement, box: Box, turn: Quarter): PhotoView {
  const k = Math.min(1, 700 / Math.max(box.w, box.h));
  const width = Math.max(1, Math.round(box.w * k)), height = Math.max(1, Math.round(box.h * k));
  const read = (src: HTMLCanvasElement) => {
    const c = document.createElement("canvas");
    c.width = width;
    c.height = height;
    const g = c.getContext("2d", { willReadFrequently: true })!;
    g.imageSmoothingQuality = "high";
    g.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, width, height);
    return g.getImageData(0, 0, width, height).data;
  };
  const rgba = read(photo), m = read(mask);
  for (let i = 0; i < rgba.length; i += 4) rgba[i + 3] = m[i]!;
  return { turn, width, height, rgba, box: { x: 0, y: 0, w: width, h: height } };
}

type KeptPhoto = Kept & { was?: Kept };
type KeptView = Omit<PhotoView, "rgba"> & { px: Kept };
/** The cut-out sides the Pocket 4 used, for the colours and the outline check (kit 1.9.42). */
async function madeViews(side: (file: `view-${ViewId}.png`) => Promise<Blob | null | undefined>): Promise<PhotoView[]> {
  const got = await Promise.all(
    VIEWS.map(async (v, turn): Promise<PhotoView | null> => {
      try {
        const png = await side(`view-${v.id}.png`);
        if (!png) return null; // that side wasn't used
        const bmp = await createImageBitmap(png);
        const c = document.createElement("canvas");
        c.width = bmp.width;
        c.height = bmp.height;
        const g = c.getContext("2d", { willReadFrequently: true })!;
        g.drawImage(bmp, 0, 0);
        bmp.close();
        return { turn: turn as Quarter, width: c.width, height: c.height, rgba: g.getImageData(0, 0, c.width, c.height).data, box: { x: 0, y: 0, w: c.width, h: c.height } };
      } catch {
        return null; // it didn't load
      }
    }),
  );
  return got.filter((v) => v !== null);
}
/** The same sides for a finished model opened later, on any device. */
const savedViews = (peers: Peer[], id: string) => madeViews(async (f) => (await findPrint(peers, id, `/${f}`))?.blob());

type Open = { id: string; session?: string | undefined };
type SavedPrint = {
  photos: Partial<Record<ViewId, KeptPhoto>>;
  views: KeptView[];
  look: (Omit<SavedLook, "paint"> & { paint: Kept }) | null;
  open: Open | null;
  /** The finished model as it looks, so it can be seen with every computer off. */
  seen?: { report: PrintReport; stl: Kept };
  plain: Record<string, unknown>;
};
const PLAIN = ["height", "printer", "ask", "applied", "tries", "warn", "model", "job", "object", "objectOf"] as const;

/** A finished model, ready to look at. */
async function shown(o: Open, report: PrintReport, stl: Blob, views: PhotoView[], printer: PrinterId): Promise<Result> {
  const shape = readShape(readStl(await stl.arrayBuffer()));
  return { id: o.id, report, shape, stl, views, front: 0, match: null, printer: report.printer ?? printer, session: o.session, ...(views.length ? compareOutline(shape, views) : {}) };
}

/** Why nothing can be made right now, in plain words. */
export function lockNote(link: Pick<DriveLink, "peers">): string {
  const pocket = link.peers?.find((p) => p.id === "pocket");
  if (pocket?.status.forge_off) return "The Pocket 4 is in game mode. Press FORGE ON (Settings, Machines) to make or change a model.";
  if (pocket) return "The Pocket 4 is on, but the RTX 5080 isn't connected. Dock it to make or change a model.";
  return "Turn on the Pocket 4 with the RTX 5080 docked to make or change a model.";
}

defineTool("print3d", {
  keys: [...PLAIN, "photos", "views", "look", "result", "want"],
  busy: (s) => typeof s["step"] === "string",
  async save(s, keep) {
    const photos = (s["photos"] ?? {}) as Photos;
    const r = s["result"] as Result | null | undefined;
    const open: Open | null = r?.report.ok ? { id: r.id, session: r.session } : ((s["want"] as Open | null | undefined) ?? null);
    if (!Object.keys(photos).length && !open) return null;
    const out: SavedPrint = { photos: {}, views: [], look: null, open, plain: Object.fromEntries(PLAIN.map((k) => [k, s[k]])) };
    for (const [k, p] of Object.entries(photos) as [ViewId, Photo][]) out.photos[k] = { ...(await keep(p.file)), ...(p.was ? { was: await keep(p.was.file) } : {}) };
    for (const { rgba, ...v } of (s["views"] ?? []) as PhotoView[]) out.views.push({ ...v, px: await keep(await squash(new Blob([rgba as BlobPart]))) });
    if (r?.report.ok && r.stl) out.seen = { report: r.report, stl: await keep(await squash(r.stl)) };
    const look = s["look"] as SavedLook | null | undefined;
    if (look) out.look = { ...look, paint: await keep(await squash(new Blob([look.paint as BlobPart]))) };
    const words = String(s["applied"] || s["ask"] || "").trim();
    const front = photos.front ?? Object.values(photos)[0];
    return { title: words || `3D print, ${s["height"] ?? 100} mm`, thumb: front ? thumb(front.canvas) : "", data: out };
  },
  async load(data, file) {
    const d = data as SavedPrint;
    const photos: Photos = {};
    for (const [k, p] of Object.entries(d.photos) as [ViewId, KeptPhoto][]) photos[k] = { ...(await loadPhoto(await file(p))), ...(p.was ? { was: await loadPhoto(await file(p.was)) } : {}) };
    const views: PhotoView[] = [];
    for (const { px, ...v } of d.views) views.push({ ...v, rgba: new Uint8ClampedArray(await unsquash(await file(px))) });
    const look = d.look && { ...d.look, paint: await unsquash(await file(d.look.paint)) };
    const s = { ...Object.fromEntries(Object.entries(d.plain).filter(([, v]) => v !== undefined)), photos, views, look, want: d.open };
    if (!d.seen || !d.open) return s;
    try {
      const stl = new Blob([(await unsquash(await file(d.seen.stl))) as BlobPart]);
      return { ...s, want: null, result: await shown(d.open, d.seen.report, stl, views, d.plain["printer"] as PrinterId) };
    } catch {
      return s; // the saved view didn't open: it's read from the computer instead
    }
  },
});

export const Print3D = () => <ChatFrame tool="print3d">{(chat) => <PrintDesk chat={chat} />}</ChatFrame>;

function PrintDesk({ chat }: { chat: LiveChat }) {
  const link = useDriveLink();
  const beast = beastVerified(link);
  const base = beast ? (link.base ?? null) : null;
  /** Saved work is always there to look at; only making or changing a model needs the RTX 5080. */
  const peers: Peer[] = link.peers ?? [];
  const reach = peers.map((p) => p.base).sort().join();
  const [found, setSetup] = useState<PrintSetup | null>(null);
  const setup = base ? found : null;
  const [setupErr, setSetupErr] = useState<string | null>(null);
  const [photos, setPhotos] = useChatState<Photos>(chat, "photos", {});
  const [height, setHeight] = useChatState(chat, "height", "100");
  const [printer, setPrinter] = useChatState<PrinterId>(chat, "printer", savedPrinter);
  const [ask, setAsk] = useChatState(chat, "ask", "");
  const [applied, setApplied] = useChatState(chat, "applied", "");
  const [tries, setTries] = useChatState<1 | 3>(chat, "tries", 3);
  const [step, showStep] = useChatState<string | null>(chat, "step", null);
  const [error, setError] = useChatState<string | null>(chat, "error", null);
  const [warn, setWarn] = useChatState<string[]>(chat, "warn", []);
  const [model, setModel] = useChatState<Model | null>(chat, "model", null);
  /** The object cut out of the photos: for the colours and the outline check. */
  const [views, setViews] = useChatState<PhotoView[]>(chat, "views", []);
  const [result, setResult] = useChatState<Result | null>(chat, "result", null);
  const resultNow = useRef(result);
  resultNow.current = result;
  const [look, setLook] = useChatState<SavedLook | null>(chat, "look", null);
  /** The job that's making something, so it's found again after the studio was closed. */
  const [job, setJob] = useChatState<string | null>(chat, "job", null);
  /** A finished model to open from the computer. */
  const [want, setWant] = useChatState<Open | null>(chat, "want", null);
  /** What OG BOT sees in the photos, and which photos that was. */
  const [object, setObject] = useChatState<ObjectLook | null>(chat, "object", null);
  const [objectOf, setObjectOf] = useChatState(chat, "objectOf", "");
  const [askMeshy, setAskMeshy] = useState(false);
  /** The always-on Intel PC keeps jobs for the RTX 5080 while it's away (kit 1.9.31). */
  const intel = peers.find((p) => p.id === "intel" && !p.status.forge_off)?.base ?? null;
  const [queued, setQueued] = useState<QueuedJob[]>([]);
  const [queueBusy, setQueueBusy] = useState(false);
  useEffect(() => {
    if (!intel) return;
    let live = true;
    const look = () => void listQueue(intel).then((j) => live && setQueued(j.filter((x) => x.kind === "print").slice(0, 8)));
    look();
    const t = setInterval(look, 15_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [intel]);
  const queueIt = async () => {
    if (!intel) return;
    setQueueBusy(true);
    setError(null);
    try {
      const stamp = Date.now().toString(36);
      const shots = await Promise.all(
        used.map(async (v, i) => {
          // The same close-up of the object the immediate route sends (Forge #49).
          const url = closeUp(photos[v.id]!.canvas, known, i).toDataURL("image/png");
          return { id: v.id, label: v.label, png: url.slice(url.indexOf(",") + 1) };
        }),
      );
      const job = await sendToQueue(intel, queueBody({ title: printTitle, stamp, session: newJobId(), keep: sameObject(used.map((v) => v.id), known), photos: shots, tries, height_mm: mm, printer: kitPrinter, real: sizesFor(known), car: isCar(known), drawn: drawnPlan({ look: known, used: used.map((v) => v.id), stamp, tries, height_mm: mm, printer: kitPrinter, seed: randomSeed }) }));
      setQueued((q) => [job, ...q.filter((x) => x.id !== job.id)]);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setQueueBusy(false);
    }
  };
  // Leaving this screen or opening another chat doesn't stop the work: it carries on in this chat.
  const abort = chatRef<AbortController | null>(chat, "abort", null);
  const lead = chatRef<LeadJob | null>(chat, "lead", null);
  const resultRef = useRef<HTMLDivElement>(null);
  const setStep = (t: string | null) => {
    showStep(t);
    if (t) lead.current?.step(t);
  };
  const jobs = useJobs();
  /** Started from this chat before the studio was closed, or on another device. */
  const mine = job && !lead.current ? jobs.find((j) => j.id === job) : undefined;
  const elsewhere = jobs.find((j) => j.kind === "print" && j.state === "running" && j.id !== job);

  const refresh = useCallback(async () => {
    if (!base) return;
    try {
      setSetup(await getSetup(base));
      setSetupErr(null);
    } catch (e) {
      setSetupErr((e as Error).message);
    }
  }, [base]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), setup?.setting_up ? 2000 : 15_000);
    return () => clearInterval(t);
  }, [refresh, setup?.setting_up]);

  const used = VIEWS.filter((v) => photos[v.id]);
  const mm = Number(height);
  const sizeOk = Number.isFinite(mm) && mm >= 5 && mm <= 1000;
  const away = mine?.state === "running";
  const busy = step !== null || away;

  const photosKey = used.map((v) => `${v.id}${photos[v.id]!.file.size}`).join();
  const known = object && objectOf === photosKey ? object : null;
  /** Work out what it is before anything is built. Null when the AI that sees isn't there yet: the photos still work without. */
  const lookFirst = async (signal: AbortSignal, again = false): Promise<ObjectLook | null> => {
    if (known && !again) return known;
    setStep("Working out what it is");
    const small = (c: HTMLCanvasElement) => {
      const k = Math.min(1, 1024 / Math.max(c.width, c.height));
      const t = document.createElement("canvas");
      t.width = Math.round(c.width * k);
      t.height = Math.round(c.height * k);
      t.getContext("2d")!.drawImage(c, 0, 0, t.width, t.height);
      return t.toDataURL("image/jpeg", 0.88).split(",")[1]!;
    };
    try {
      const l = await lookAt({ ollamaUrl: `${base}/ollama`, images: used.map((v) => small(photos[v.id]!.canvas)), sides: used.map((v) => v.label), hint: [object?.name && again ? `It is a ${object.name}` : "", ask].filter(Boolean).join(". "), signal, onWait: () => setStep("Waiting for the job before it to finish. Keep this open") });
      setObject(l);
      setObjectOf(photosKey);
      return l;
    } catch (e) {
      if (signal.aborted) throw e;
      setWarn([(e as Error).message === "no-model" ? "The AI that recognises objects is still downloading to the Pocket 4 (6 GB), so this was made without knowing what it is." : `It couldn't work out what the object is first (${(e as Error).message})`]);
      return null;
    }
  };
  const lookNow = () => {
    const ac = new AbortController();
    abort.current = ac;
    setError(null);
    setWarn([]);
    void lookFirst(ac.signal, true)
      .catch(() => null)
      .finally(() => {
        abort.current = null;
        setStep(null);
      });
  };

  const run = async (kind: "print" | "image", title: string, work: (signal: AbortSignal) => Promise<Result | null | void>) => {
    const ac = new AbortController();
    abort.current = ac;
    setError(null);
    setResult(null);
    setWant(null);
    const front = photos.front;
    const led = (lead.current = leadJob(
      base!,
      { kind, title, meta: { height_mm: mm, printer: kitPrinter, chat: chat.id, ...(front ? { thumb: thumb(front.canvas) } : {}) } },
      () => ac.abort(),
    ));
    setJob(led.id);
    await led.ready;
    try {
      const r = await work(ac.signal);
      if (r && !r.report.ok) led.close("failed", { error: r.report.reasons.join(" ") });
      else led.close(ac.signal.aborted && !r ? "stopped" : "done", r ? { print: r.id } : {});
    } catch (e) {
      led.close(ac.signal.aborted ? "stopped" : "failed", { error: ac.signal.aborted ? "" : (e as Error).message });
      if (!ac.signal.aborted) setError((e as Error).message);
    } finally {
      lead.current = null;
      setJob(null);
      setStep(null);
    }
  };

  /** Kits before 1.9.15 don't know the H3C yet (they update by themselves). */
  const kitPrinter = printer.startsWith("h3c") && !setup?.style ? "fdm" : printer;

  const check = async (m: Model, views: PhotoView[], label: string, signal: AbortSignal, seen: ObjectLook | null = known): Promise<Result> => {
    const say = (t: string) => setStep(label + t);
    say("Checking and repairing");
    const r = await checkModel(base!, m, mm, kitPrinter, say, signal, lead.current?.id, sizesFor(seen));
    const out: Result = { ...r, shape: null, views, front: 0, match: null, printer, session: lead.current?.id };
    if (!r.report.ok) return out;
    try {
      const stl = await printFile(base!, r.id, "preview.stl");
      const shape = readShape(readStl(await stl.arrayBuffer()));
      return { ...out, shape, stl, ...(views.length ? compareOutline(shape, views) : {}) };
    } catch {
      return out; // the files are fine, only the view didn't load
    }
  };

  const comfyRun = async (graph: Record<string, unknown>, label: string, signal: AbortSignal) => {
    const comfy = `${base}/comfy`;
    const q = await queueComfy(comfy, graph, lead.current ? { id: lead.current.id, kind: lead.current.kind, title: lead.current.title } : undefined);
    if (!q.ok || !q.promptId) throw new Error(q.message);
    const t0 = Date.now();
    try {
      const r = await waitComfy(comfy, q.promptId, () => setStep(`${label} · ${Math.round((Date.now() - t0) / 1000)} s`), signal);
      return { ...r, id: q.promptId };
    } catch (e) {
      if (signal.aborted) await cancelRender(comfy, q.promptId);
      throw e;
    }
  };

  /** Cut the object out of every photo on the graphics card. */
  const findObject = async (stamp: string, signal: AbortSignal, seen: ObjectLook | null): Promise<Cut> => {
    const comfy = `${base}/comfy`;
    const files = [];
    const close = used.map((v, i) => closeUp(photos[v.id]!.canvas, seen, i));
    for (const [i, v] of used.entries()) files.push(await upload(comfy, close[i]!, `og-print-${stamp}-${v.id}.png`));
    const cut = await comfyRun(cutoutWorkflow(files), "Finding the object in your photos", signal);
    if (cut.error) throw new Error(cut.error);
    const out: Cut = { masks: [], boxes: [], notes: [], views: [] };
    for (const [i, v] of used.entries()) {
      const f = nodeFiles(cut.history, cut.id, `mask${i}`)[0];
      const blob = f && (await fetch(viewUrl(comfy, f)).then((r) => (r.ok ? r.blob() : null)));
      if (!blob) throw new Error("The cut-out didn't come back from ComfyUI. Try again.");
      const photo = close[i]!;
      const bmp = await createImageBitmap(blob);
      const m = document.createElement("canvas");
      m.width = photo.width;
      m.height = photo.height;
      const mc = m.getContext("2d", { willReadFrequently: true })!;
      mc.drawImage(bmp, 0, 0, m.width, m.height);
      bmp.close();
      const box = maskBox(mc.getImageData(0, 0, m.width, m.height).data, m.width, m.height);
      const side = v.label.toLowerCase();
      if (!box) throw new Error(`The object doesn't stand out in the ${side} photo. Use a plain background and fill the frame with it.`);
      if (touchesEdge(box, m.width, m.height)) out.notes.push(`The object reaches the edge of the ${side} photo, so that part may come out cut off.`);
      if (Math.max(box.w, box.h) < 900) out.notes.push(`The object is only ${Math.max(box.w, box.h)} pixels big in the ${side} photo, so fine detail is lost. Take it closer, or send the original file instead of a chat copy.`);
      out.masks.push(m);
      out.boxes.push(box);
      out.views.push(cutView(photo, m, box, VIEWS.findIndex((x) => x.id === v.id) as Quarter));
    }
    return out;
  };

  /** Change the photos with words. Always from the photos as added, so wording can be tuned without wearing them out. */
  const changePhotos = () =>
    run("image", `Photo change: ${ask.trim()}`, async (signal) => {
      const comfy = `${base}/comfy`;
      const words = ask.trim();
      setGpuBusy(true);
      setModel(null);
      setWarn([]);
      try {
        setStep("Getting the graphics card ready");
        prepareEngine("image");
        await waitForComfy(comfy, { signal, onWait: (t) => setStep(`Starting ComfyUI on the Pocket 4 (${t} s)`) });
        const stamp = Date.now().toString(36);
        const seed = randomSeed();
        const done: Photos = {};
        let front: string | null = null;
        for (const v of used) {
          const src = photos[v.id]!.was ?? photos[v.id]!;
          const file = await upload(comfy, src.canvas, `og-print-${stamp}-${v.id}-was.png`);
          const text = editPrompt(words, v.label, front !== null);
          const made = await comfyRun(editWorkflow(file, front, text, seed), `Changing the ${v.label.toLowerCase()} photo`, signal);
          if (made.error) throw new Error(outOfMemory(made.error) ? "The card ran out of memory. Close other GPU apps on the laptop and try again." : made.error);
          const f = nodeFiles(made.history, made.id, "save")[0];
          const blob = f && (await fetch(viewUrl(comfy, f)).then((r) => (r.ok ? r.blob() : null)));
          if (!blob) throw new Error("The changed photo didn't come back. Try again.");
          const photo = await loadPhoto(blob);
          done[v.id] = { ...photo, was: src };
          if (v.id === "front" && used.length > 1) front = await upload(comfy, photo.canvas, `og-print-${stamp}-front-new.png`);
        }
        setPhotos((o) => ({ ...o, ...done })); // all sides or none, so they never disagree
        setApplied(words);
      } finally {
        setGpuBusy(false);
      }
    });
  const undoChange = () => {
    setPhotos((o) => Object.fromEntries(Object.entries(o).map(([k, p]) => [k, p?.was ?? p])) as Photos);
    setApplied("");
  };

  const printTitle = `3D print, ${height} mm${applied ? `: ${applied}` : ""}`;
  const makeOnGpu = () =>
    run("print", printTitle, async (signal) => {
      const comfy = `${base}/comfy`;
      setGpuBusy(true);
      setModel(null);
      setWarn([]);
      try {
        const seen = await lookFirst(signal); // before ComfyUI takes the card: this AI shares it
        setStep("Getting the graphics card ready");
        prepareEngine("image");
        const info = await waitForComfy(comfy, { signal, onWait: (t) => setStep(`Starting ComfyUI on the Pocket 4 (${t} s)`) });
        if (!comfyCanPrint(info)) throw new Error("ComfyUI on the laptop is too old for this. In its ComfyUI_windows_portable\\update folder, run update_comfyui.bat, then try again.");
        // Only the photos travel; the Pocket 4 does every step itself, so this device can sleep (kit 1.9.28).
        const stamp = Date.now().toString(36);
        const files: string[] = [];
        for (const [i, v] of used.entries()) {
          const photo = closeUp(photos[v.id]!.canvas, seen, i);
          if (Math.max(photo.width, photo.height) < 700) setWarn((w) => [...w, `The object is only about ${Math.max(photo.width, photo.height)} pixels wide in the ${v.label.toLowerCase()} photo, so fine detail is lost. Use the original photo instead of a screenshot of it, or take it closer.`]);
          setStep(`Sending the ${v.label.toLowerCase()} photo to the Pocket 4`);
          files.push(await upload(comfy, photo, `og-print-${stamp}-${v.id}.png`));
        }
        // Known object: every side the photos don't show straight on is drawn first, so its depth isn't a guess.
        const real = setup?.real ? sizesFor(seen) : null;
        const same = sameObject(used.map((v) => v.id), seen);
        const plan = setup?.real && canDraw(seen) && setup.edit ? planSides(used.map((v) => v.id), seen) : null;
        const fileOf = Object.fromEntries(used.map((v, i) => [v.id, files[i]!])) as Record<ViewId, string>;
        const label = (id: ViewId) => VIEWS.find((v) => v.id === id)!.label;
        const cutName = (id: ViewId) => `og-print-${stamp}-${id}-cut.png`;
        const draw = plan && seen ? drawSteps({ look: seen, plan, from: (v) => drawFrom(used.map((x) => x.id), seen, v).map((x) => fileOf[x]), stamp, label, seed: randomSeed }) : [];
        const twin = plan?.mirror === "left" ? "right" : "left";
        const shots: MakeBody["photos"] = plan
          ? VIEWS.map(({ id }) => {
              const from = plan.mirror === id ? twin : id;
              const drawn = draw.find((d) => d.id === from);
              return { id, file: drawn?.file ?? fileOf[plan.keep[from]!], cut: cutName(id), label: label(id), ...(drawn || plan.mirror === id ? { drawn: true } : {}), ...(plan.mirror === id ? { mirror: true } : {}) };
            })
          : same.map((id) => ({ id, file: fileOf[id], cut: cutName(id), label: label(id) }));
        const sides = shots.map((p) => ({ id: p.id, file: p.cut }));
        const flat = draw.length > 0;
        const shapes = Array.from({ length: tries }, () => {
          const seed = randomSeed();
          return [shapeWorkflow(sides, seed, 1536, flat), shapeWorkflow(sides, seed, 1024, flat)];
        });
        const make = {
          photos: shots,
          ...(draw.length ? { draw } : {}),
          ...(real ? { real } : {}),
          ...(isCar(seen) ? { car: true } : {}),
          cutout: cutoutWorkflow(shots.map((p) => p.file)),
          shapes,
          height_mm: mm,
          printer: kitPrinter,
        };
        const r = await makeModel(base!, make, (t: string) => setStep(`${t} (on the Pocket 4: you can close this)`), signal, lead.current?.id);
        setWarn((w) => [...w, ...(r.report.notes ?? [])]);
        const out: Result = { ...r, shape: null, views: [], front: 0, match: null, printer, session: lead.current?.id };
        if (!r.report.ok) return out;
        try {
          const stl = await printFile(base!, r.id, "preview.stl");
          const shape = readShape(readStl(await stl.arrayBuffer()));
          const seenSides = await madeViews((f) => printFile(base!, r.id, f));
          setViews(seenSides);
          const made = { ...out, shape, stl, views: seenSides, ...(seenSides.length ? compareOutline(shape, seenSides) : {}) };
          setResult(made);
          return made;
        } catch {
          return out; // the files are fine, only the view didn't load
        }
      } finally {
        setGpuBusy(false);
      }
    });

  const makeWithMeshy = () =>
    run("print", `${printTitle} (Meshy)`, async (signal) => {
      setAskMeshy(false);
      setModel(null);
      setWarn([]);
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error("Meshy needs your D.EV Google sign-in.");
      const seen = await lookFirst(signal);
      // The cut-outs only serve the colours and the outline check here, so carry on without them.
      const cut = await findObject(Date.now().toString(36), signal, seen).catch(() => null);
      if (signal.aborted) return;
      setWarn((w) => [...w, ...(cut?.notes ?? [])]);
      setStep("Sending the photos to Meshy");
      const images = used.map((v, i) => closeUp(photos[v.id]!.canvas, seen, i).toDataURL("image/jpeg", 0.92));
      const url = await meshyModel(token, images, (p) => setStep(`Meshy is building it · ${p}%`), signal);
      const views = cut?.views ?? [];
      setViews(views);
      setModel({ url });
      const made = await check({ url }, views, "", signal, seen);
      setResult(made);
      return made;
    });

  // A finished model: from this chat's last visit, from Job history, or made while the studio was closed.
  const opening = useRef("");
  useEffect(() => {
    if (!want || !peers.length || lead.current || opening.current === want.id) return;
    opening.current = want.id;
    showStep("Opening your model");
    void (async () => {
      try {
        const report = ((await (await findPrint(peers, want.id))?.json()) as { report?: PrintReport } | undefined)?.report;
        const stl = report && (await (await findPrint(peers, want.id, "/preview.stl"))?.blob());
        if (!report || !stl) {
          if (!peers.some((p) => p.id === "pocket")) return void (opening.current = ""); // the note on screen says it's off
          throw new Error("The finished model isn't on your computers any more. Your photos are here, so you can make it again.");
        }
        // Its own coloured sides, or it opens plain white (the owner, 25 Dec: "make the images always show in colour").
        const own = views.length ? views : await savedViews(peers, want.id);
        if (own !== views) setViews(own);
        setResult(await shown(want, report, stl, own, printer));
        setWant(null);
        setError(null);
      } catch (e) {
        opening.current = ""; // still wanted: the next connection tries again
        setError((e as Error).message);
      } finally {
        showStep(null);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reach, want]);

  // A model this chat kept without its colours: they're fetched when the computer that made it is on.
  const colouring = useRef("");
  const white = result?.report.ok && result.shape && !result.views.length ? result.id : "";
  useEffect(() => {
    const key = `${white} ${reach}`;
    if (!white || !peers.length || colouring.current === key) return;
    colouring.current = key;
    void savedViews(peers, white).then((own) => {
      if (!own.length || resultNow.current?.id !== white) return;
      setViews(own);
      setResult((r) => (r?.id === white && r.shape ? { ...r, views: own, ...compareOutline(r.shape, own) } : r));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [white, reach]);

  // The job this chat was waiting for has ended without this screen.
  useEffect(() => {
    if (!mine || mine.state === "running") return;
    setJob(null);
    if (mine.print) setWant({ id: mine.print, session: mine.id });
    else if (mine.state !== "stopped") setError(mine.kind === "image" ? "The studio was closed before your photos were changed. Change them again." : mine.error || "That print wasn't finished. Make it again.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine?.state]);

  const beginSetup = () => base && void startSetup(base).then((s) => (setSetup(s), setSetupErr(s.error ?? null))).catch((e: Error) => setSetupErr(e.message));
  const changed = used.some((v) => photos[v.id]?.was);
  const ready = setup?.comfy && setup.models;
  const p = setup?.progress;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      {elsewhere && !busy && (
        <div role="status" className="og-hairline flex flex-wrap items-center justify-between gap-2 rounded-xl bg-card/60 p-3 text-sm text-foreground">
          <span>A 3D print is already being made, and a new one waits in line behind it. {elsewhere.step}</span>
          <Btn variant="ghost" onClick={() => openTool("history")}>
            See it
          </Btn>
        </div>
      )}
      {!beast && (
        <div role="status" className="og-hairline rounded-xl bg-card/60 p-3 text-sm">
          <p className="font-semibold text-foreground">{used.length || result || want ? "Your saved work is all here to look at" : "You can get your photos ready now"}</p>
          <p className="mt-1 text-muted-foreground">{lockNote(link)}</p>
          {want && !busy && !peers.some((p) => p.id === "pocket") && <p className="mt-1 text-muted-foreground">The finished 3D model is on the Pocket 4. It opens here when that computer is on.</p>}
        </div>
      )}
      {beast && !ready && (
        <Panel title="One-time setup">
          {setupErr ? (
            <p className="text-sm text-destructive">{setupErr}</p>
          ) : !setup ? (
            <p className="text-sm text-muted-foreground">Checking the laptop…</p>
          ) : !setup.comfy ? (
            <p className="text-sm text-foreground">ComfyUI isn't installed on this computer, so it can't build shapes yet.</p>
          ) : (
            <>
              <p className="text-sm text-foreground">
                The RTX 5080 needs its 3D models first: a {setup.missing_gb} GB download ({setup.free_gb} GB free). It carries on by itself if it's cut off.
              </p>
              {setup.setting_up ? (
                <p role="status" className="mt-3 flex items-center gap-2 text-sm tabular-nums text-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {p?.step ?? "Working"}
                  {p?.total_mb ? ` · ${(p.done_mb! / 1000).toFixed(1)} of ${(p.total_mb / 1000).toFixed(1)} GB` : ""}
                </p>
              ) : (
                <Btn className="mt-3" onClick={beginSetup}>
                  {p?.error ? "Carry on downloading" : "Download 3D models"}
                </Btn>
              )}
              {p?.error && !setup.setting_up && <p className="mt-2 text-sm text-destructive">{p.error}</p>}
            </>
          )}
        </Panel>
      )}

      <Panel title="Print 3D">
        <p className="text-sm text-muted-foreground">
          One photo works, but the back is then a guess. Add the other sides for a true copy. Plain background, whole object in frame, same distance each time.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {VIEWS.map((v) => {
            const ph = photos[v.id];
            return (
              <div key={v.id} className="relative">
                <label className={cn("og-hairline flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-xl bg-card/60 p-2 text-center focus-within:ring-2 focus-within:ring-primary", busy && "pointer-events-none opacity-60")}>
                  {ph ? (
                    <img src={ph.url} alt={`${v.label} of the object`} className="h-full w-full object-contain" />
                  ) : (
                    <>
                      <ImagePlus className="h-5 w-5 text-primary" aria-hidden />
                      <span className="text-sm font-semibold text-foreground">{v.label}</span>
                      <span className="text-[11px] text-muted-foreground">{v.hint}</span>
                    </>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    disabled={busy}
                    aria-label={`${v.label} photo`}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f)
                        void loadPhoto(f)
                          .then((x) => (setPhotos((o) => ({ ...o, [v.id]: x })), setError(null)))
                          .catch(() => setError("That photo couldn't be opened. Use a JPG or PNG."));
                    }}
                  />
                </label>
                {ph && !busy && (
                  <button
                    aria-label={`Remove the ${v.label.toLowerCase()} photo`}
                    onClick={() => setPhotos(({ [v.id]: _, ...rest }) => rest)}
                    className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-background/90 text-foreground"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                )}
                {ph?.was && <span className="absolute bottom-1 left-1 rounded-md bg-background/90 px-2 py-0.5 text-[11px] font-semibold text-foreground">Changed</span>}
              </div>
            );
          })}
        </div>

        <div className="mt-4">
          <label className="text-sm text-foreground">
            Describe a change or improvement (optional)
            <textarea className={cn(inputCls, "mt-1 min-h-16")} rows={2} maxLength={500} value={ask} disabled={busy} placeholder="For example: close its mouth and add a small crown" onChange={(e) => setAsk(e.target.value)} />
          </label>
          <div className="mt-1 flex flex-wrap gap-2">
            {IDEAS.map((t) => (
              <button key={t} disabled={busy} onClick={() => setAsk((a) => (a.includes(t) ? a : [a.trim().replace(/\.$/, ""), t].filter(Boolean).join(". ")))} className="rounded-lg border border-border/70 bg-background/40 px-2.5 py-1.5 text-left text-xs text-muted-foreground hover:text-foreground disabled:opacity-40">
                {t}
              </button>
            ))}
          </div>
          {changed && !busy && (
            <p className="mt-2 text-sm text-foreground">
              These are your changed photos. Happy? Make it with Meshy. If not, reword it and change them again.{" "}
              <button className="font-semibold text-primary underline" onClick={undoChange}>
                Use my own photos
              </button>
            </p>
          )}
          {ask.trim() && setup && ready && !setup.edit && !busy && (
            <div className="mt-2 text-sm text-muted-foreground">
              {!setup.style
                ? "This arrives with the laptop's next kit update, within half an hour."
                : setup.setting_up
                  ? `${p?.step ?? "Downloading"}${p?.total_mb ? ` · ${(p.done_mb! / 1000).toFixed(1)} of ${(p.total_mb / 1000).toFixed(1)} GB` : ""}`
                  : `Changing photos with words needs one more download (${setup.missing_gb} GB). ${p?.error ?? ""}`}
              {setup.style && !setup.setting_up && (
                <Btn className="mt-2 block" variant="ghost" onClick={beginSetup}>
                  Download the photo editor
                </Btn>
              )}
            </div>
          )}
        </div>

        {used.length > 0 && (known || (beast && !busy)) && (
          <div className="og-hairline mt-4 rounded-xl bg-card/60 p-3">
            {!known ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-muted-foreground">OG BOT works out what it is and its real size before building.</p>
                <Btn variant="ghost" onClick={lookNow}>
                  Look now
                </Btn>
              </div>
            ) : (
              <>
                <label className="text-sm text-foreground">
                  OG BOT sees{known.sure === "high" ? "" : " (not sure, correct it if it's wrong)"}
                  <input className={cn(inputCls, "mt-1")} value={known.name} disabled={busy} maxLength={80} onChange={(e) => setObject({ ...known, name: e.target.value, sure: "high" })} />
                </label>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {(["length_mm", "width_mm", "height_mm"] as const).map((k) => (
                    <label key={k} className="text-xs text-muted-foreground">
                      Real {k.replace("_mm", "")}, mm
                      <input className={cn(inputCls, "mt-1")} type="number" inputMode="decimal" min={0} value={known[k] || ""} disabled={busy} onChange={(e) => setObject({ ...known, sizes: undefined, [k]: Math.max(0, Number(e.target.value)) || 0 })} />
                    </label>
                  ))}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{known.clues} Changed the name? Press Look again for its real size.</p>
                {used.length > 1 && (
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground" aria-label="What each photo shows">
                    {used.map((v, i) => (
                      <li key={v.id} className={cn(known.same?.[i] === false && "text-warning")}>
                        Photo {i + 1}: {known.same?.[i] === false ? "looks like something else, so it's left out" : `${known.angles[i]}${known.adds?.[i] ? `. ${known.adds[i]}` : ""}`}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap gap-1" aria-label={`Colours: ${known.colours.map((c) => c.part).join(", ")}`}>
                    {known.colours.map((c, i) => (
                      <span key={i} title={c.part} className="h-6 w-6 rounded-md border border-border" style={{ background: c.hex }} />
                    ))}
                  </span>
                  {beast && !busy && (
                    <Btn variant="ghost" onClick={lookNow}>
                      Look again
                    </Btn>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="text-sm text-foreground">
            Height in mm
            <input className={cn(inputCls, "mt-1")} type="number" inputMode="decimal" min={5} max={1000} value={height} disabled={busy} onChange={(e) => setHeight(e.target.value)} />
            {!sizeOk && <span className="text-xs text-destructive">Between 5 and 1000 mm.</span>}
          </label>
          <label className="text-sm text-foreground">
            Printer
            <select className={cn(inputCls, "mt-1")} value={printer} disabled={busy} onChange={(e) => {
                setPrinter(e.target.value as PrinterId);
                try {
                  localStorage.setItem(PRINTER_KEY, e.target.value);
                } catch {
                  // storage is off: it's asked again next time
                }
              }}>
              {PRINTERS.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}: {x.hint.toLowerCase()}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-foreground">
            Accuracy
            <select className={cn(inputCls, "mt-1")} value={tries} disabled={busy} onChange={(e) => setTries(Number(e.target.value) as 1 | 3)}>
              <option value={3}>Best: 3 tries, keeps the closest to your photos</option>
              <option value={1}>Quick: 1 try</option>
            </select>
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {busy ? (
            <>
              <span role="status" className="flex items-center gap-2 text-sm tabular-nums text-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {step ?? mine?.step ?? "Working"}
              </span>
              <Btn variant="ghost" onClick={() => (mine ? void stopJob(mine) : abort.current?.abort())}>
                Stop
              </Btn>
            </>
          ) : (
            <>
              {ask.trim() && ask.trim() !== applied && setup?.edit && (
                <Btn disabled={!photos.front} onClick={() => void changePhotos()}>
                  {changed ? "Change them again" : "Change my photos first"}
                </Btn>
              )}
              {/* The owner, 2026-12-24: "We use meshi until my version is build properly n tested": Meshy makes customer samples. */}
              <Btn variant={ask.trim() && ask.trim() !== applied && setup?.edit ? "ghost" : "primary"} disabled={!photos.front || !sizeOk || !setup?.comfy} onClick={() => setAskMeshy(true)}>
                Make it with Meshy
              </Btn>
              <Btn variant="ghost" disabled={!photos.front || !sizeOk || !ready} onClick={() => void makeOnGpu()}>
                Make it on my GPU (testing)
              </Btn>
              {!beast && intel && (
                <Btn disabled={!photos.front || !sizeOk || queueBusy} onClick={() => void queueIt()}>
                  {queueBusy ? "Sending to the Intel PC…" : "Queue it on the Intel PC"}
                </Btn>
              )}
              {!photos.front && <span className="text-xs text-muted-foreground">Add the front photo to start.</span>}
            </>
          )}
        </div>
        {!beast && intel && (
          <p className="mt-2 text-xs text-muted-foreground">The Intel PC keeps it and sends it to the Pocket 4 as soon as the RTX 5080 is docked. You can close this.</p>
        )}
        {queued.length > 0 && (
          <ul aria-label="Jobs on the Intel PC" className="mt-3 flex flex-col gap-2">
            {queued.map((j) => (
              <li key={j.id} className="og-hairline flex flex-wrap items-center justify-between gap-2 rounded-xl bg-card/60 p-2 text-sm">
                <span className="text-foreground">
                  {j.title}: <span className={j.state === "failed" ? "text-destructive" : "text-muted-foreground"}>{queueLine(j)}</span>
                </span>
                {j.state === "waiting" && (
                  <Btn variant="ghost" onClick={() => intel && void cancelQueued(intel, j.id).then(() => setQueued((q) => q.map((x) => (x.id === j.id ? { ...x, state: "cancelled" } : x)))).catch((e: Error) => setError(e.message))}>
                    Cancel
                  </Btn>
                )}
                {j.state === "failed" && (
                  <Btn variant="ghost" onClick={() => intel && void retryQueued(intel, j.id).then((d) => setQueued((q) => q.map((x) => (x.id === j.id ? { ...x, ...d } : x)))).catch((e: Error) => setError(e.message))}>
                    Try again
                  </Btn>
                )}
                {j.state === "sent" && j.print_id && (
                  <Btn variant="ghost" onClick={() => setWant({ id: j.print_id! })}>
                    Open
                  </Btn>
                )}
              </li>
            ))}
          </ul>
        )}
        {askMeshy && !busy && (
          <div className="og-hairline mt-3 rounded-xl bg-card/60 p-3">
            <p className="text-sm text-foreground">
              This sends {used.length === 1 ? "your photo" : `your ${used.length} photos`} to Meshy and uses {MESHY_CREDITS} Meshy credits.
            </p>
            <div className="mt-2 flex gap-2">
              <Btn onClick={() => void makeWithMeshy()}>Use {MESHY_CREDITS} credits</Btn>
              <Btn variant="ghost" onClick={() => setAskMeshy(false)}>
                Cancel
              </Btn>
            </div>
          </div>
        )}
        {error && !result && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        )}
      </Panel>

      <div ref={resultRef} className="empty:hidden">
      {result && (
        <Panel title={!result.report.ok ? "Not printable yet" : looksWrong(result.report, result.match) ? "Check it before you print it" : "Ready to print"}>
          <div className="flex items-start gap-2 text-sm text-foreground">
            {looksWrong(result.report, result.match) ? <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden /> : result.report.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <OctagonX className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />}
            <p>
              {result.report.ok
                ? `Closed solid, ${result.report.size_mm?.join(" × ")} mm (W × D × H), ${result.report.volume_cm3} cm³. The saved file was read back and passed.`
                : result.report.reasons.join(" ")}
            </p>
          </div>
          {result.match !== null && (
            <p className="mt-2 text-sm text-foreground">
              Its outline matches your {result.views.length === 1 ? "photo" : `photos from ${result.views.length} sides`} {Math.round(result.match * 100)}%
              {result.match < MATCH_LOW ? ". It doesn't look much like your photo, so look at it closely first. A sharper photo or more sides usually fixes it." : result.match < 0.8 ? ". That's low: check it closely, or add more sides and make it again." : "."}
            </p>
          )}
          {result.report.ok && !result.shape && <p className="mt-2 text-sm text-muted-foreground">The 3D view didn't load. {base ? "Check it again to see it and download it." : "Open this chat again to see it."}</p>}
          {result.report.ok && result.shape && (
            <Suspense fallback={<div className="mt-3 h-80 rounded-xl bg-background/60 sm:h-[28rem]" />}>
              <PrintStyle key={result.id} base={base} peers={peers} id={result.id} report={result.report} shape={result.shape} views={result.views} front={result.front} printer={result.printer} session={result.session} saved={look} onLook={setLook} onError={setError} />
            </Suspense>
          )}
          {error && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          )}
          {[...warn, ...result.report.notes].length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {[...warn, ...result.report.notes].map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          {(() => {
            const fix = result.report.min_height_mm ?? result.report.max_height_mm;
            return !result.report.ok && fix && fix >= 5 && fix <= 1000 ? (
              <Btn className="mt-4" onClick={() => setHeight(String(fix))}>
                Set height to {fix} mm
              </Btn>
            ) : null;
          })()}
        </Panel>
      )}
      </div>
      {model && base && !busy && (
        <Btn variant="ghost" className="self-start" disabled={!sizeOk} onClick={() => void run("print", printTitle, async (s) => {
          const made = await check(model, views, "", s);
          setResult(made);
          return made;
        })}>
          Check again at {height} mm
        </Btn>
      )}
    </div>
  );
}
