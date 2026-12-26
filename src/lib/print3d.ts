import { readHistory } from "./comfy-progress";
import { peerFetch, type Peer } from "./drive-link";
import type { StyleBody } from "./print-style";

/**
 * Print 3D: photo(s) of an object -> a 3D-printable file (the owner, 2026-12-22: "image to 3d printable ... it cant
 * fail"). Beast mode only. Pixal3D on the RTX 5080 (nodes built into ComfyUI) makes the shape; Meshy is the backup;
 * the drive kit's og_print.py checks and repairs it and only hands out files that pass every check.
 */

/** Views Pixal3D's multi-photo rig understands, a quarter turn apart. "left" is the side on YOUR right when facing it. */
export const VIEWS = [
  { id: "front", label: "Front", hint: "Needed. The whole object, straight on." },
  { id: "left", label: "Right-hand side", hint: "Walk a quarter turn to your right." },
  { id: "back", label: "Back", hint: "Another quarter turn." },
  { id: "right", label: "Left-hand side", hint: "One more quarter turn." },
] as const;
export type ViewId = (typeof VIEWS)[number]["id"];

export const PRINTERS = [
  { id: "h3c", label: "Bambu Lab H3C, 0.4 mm nozzle", hint: "Walls 1 mm or thicker, up to 9 colours" },
  { id: "h3c_fine", label: "Bambu Lab H3C, 0.2 mm nozzle", hint: "Finest detail, slower, walls 0.6 mm or thicker" },
  { id: "fdm", label: "Other filament printer", hint: "Walls 1 mm or thicker" },
  { id: "sla", label: "Resin printer", hint: "Walls 0.8 mm or thicker" },
] as const;
export type PrinterId = (typeof PRINTERS)[number]["id"];

/** How big it can print (Bambu Studio's own H3C profile). Same numbers as BED_MM in og_print.py. */
export const BED: Partial<Record<PrinterId, [number, number, number]>> = { h3c: [330, 320, 325], h3c_fine: [330, 320, 325] };

/** The biggest share of this size that fits (1 or more = it fits). A quarter turn on the bed is fine. Pure + tested. */
export function fitShare(size: number[], printer: PrinterId): number {
  const b = BED[printer];
  if (!b) return 9;
  const [x, y, z] = size as [number, number, number];
  return Math.min(b[2] / z, Math.max(Math.min(b[0] / x, b[1] / y), Math.min(b[0] / y, b[1] / x)));
}

export const MESHY_CREDITS = 20;
export const PIXAL = {
  single: "pixal3d_int8_convrot.safetensors",
  multi: "pixal3d_multiview_int8_convrot.safetensors",
  vae: "trellis_2_shape_vae_bf16.safetensors",
  vision: "dino_v3_L_naf_fp32.safetensors",
  moge: "moge_2_vitl_normal_fp16.safetensors",
  cutout: "birefnet.safetensors",
};
const NODES = ["RemoveBackground", "Pixal3DConditioning", "Pixal3DMultiViewConditioning", "Trellis2UpsampleStage", "MoGeInference", "RemeshMesh", "SaveGLB"];

/** Can this ComfyUI run it? Older versions lack the nodes. Pure + tested. */
export function comfyCanPrint(objectInfo: unknown): boolean {
  const o = (objectInfo ?? {}) as Record<string, unknown>;
  return NODES.every((n) => n in o) && JSON.stringify(o["RemeshMesh"]).includes('"solid"');
}

export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

/** Step 1: find the object in each photo (a black and white mask per photo). */
export function cutoutWorkflow(files: string[]): Graph {
  const g: Graph = { bg: { class_type: "LoadBackgroundRemovalModel", inputs: { bg_removal_name: PIXAL.cutout } } };
  files.forEach((image, i) => {
    g[`load${i}`] = { class_type: "LoadImage", inputs: { image } };
    g[`cut${i}`] = { class_type: "RemoveBackground", inputs: { bg_removal_model: ["bg", 0], image: [`load${i}`, 0], resolution: 1024 } };
    g[`toimg${i}`] = { class_type: "MaskToImage", inputs: { mask: [`cut${i}`, 0] } };
    g[`mask${i}`] = { class_type: "PreviewImage", inputs: { images: [`toimg${i}`, 0] } };
  });
  return g;
}

export const EDITOR = { model: "flux-2-klein-4b.safetensors", text: "qwen_3_4b.safetensors", vae: "flux2-vae.safetensors" };

/** What the photo editor is told. The other sides copy the change from the edited front, so all sides agree. Pure + tested. */
export function editPrompt(ask: string, side: string, withFront: boolean): string {
  const want = ask.trim().replace(/[.\s]*$/, ".");
  const keep = "Keep everything else exactly the same: the same object, shape, proportions, pose, camera angle and framing. Show the one whole object, sharp and evenly lit, on a plain light grey background.";
  return withFront
    ? `Image 1 is the ${side.toLowerCase()} view of an object. Image 2 is its front view, already changed like this: ${want} Make the same change in image 1, as it looks from that side, matching image 2. ${keep} Keep the camera angle of image 1.`
    : `${want} ${keep}`;
}

/**
 * "Describe a change" (the owner, 2026-12-22: "add a prompt along with the images"): the 3D models only read pictures, so
 * words change the photos first. ComfyUI's official FLUX.2 Klein 4B edit workflow, with its 4-step model.
 */
export function editWorkflow(file: string, frontFile: string | null, text: string, seed: number): Graph {
  const files = frontFile ? [file, frontFile] : [file];
  const g: Graph = {
    model: { class_type: "UNETLoader", inputs: { unet_name: EDITOR.model, weight_dtype: "default" } },
    clip: { class_type: "CLIPLoader", inputs: { clip_name: EDITOR.text, type: "flux2", device: "default" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: EDITOR.vae } },
    ask: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text } },
    none: { class_type: "CLIPTextEncode", inputs: { clip: ["clip", 0], text: "" } },
  };
  let pos: unknown[] = ["ask", 0];
  let neg: unknown[] = ["none", 0];
  files.forEach((image, i) => {
    g[`load${i}`] = { class_type: "LoadImage", inputs: { image } };
    g[`size${i}`] = { class_type: "ImageScaleToTotalPixels", inputs: { image: [`load${i}`, 0], upscale_method: "lanczos", megapixels: i ? 1 : 1.5, resolution_steps: 16 } };
    g[`lat${i}`] = { class_type: "VAEEncode", inputs: { pixels: [`size${i}`, 0], vae: ["vae", 0] } };
    g[`pos${i}`] = { class_type: "ReferenceLatent", inputs: { conditioning: pos, latent: [`lat${i}`, 0] } };
    g[`neg${i}`] = { class_type: "ReferenceLatent", inputs: { conditioning: neg, latent: [`lat${i}`, 0] } };
    pos = [`pos${i}`, 0];
    neg = [`neg${i}`, 0];
  });
  return Object.assign(g, {
    wh: { class_type: "GetImageSize", inputs: { image: ["size0", 0] } },
    empty: { class_type: "EmptyFlux2LatentImage", inputs: { width: ["wh", 0], height: ["wh", 1], batch_size: 1 } },
    steps: { class_type: "Flux2Scheduler", inputs: { steps: 4, width: ["wh", 0], height: ["wh", 1] } },
    noise: { class_type: "RandomNoise", inputs: { noise_seed: seed } },
    how: { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    guide: { class_type: "CFGGuider", inputs: { model: ["model", 0], positive: pos, negative: neg, cfg: 1 } },
    draw: { class_type: "SamplerCustomAdvanced", inputs: { noise: ["noise", 0], guider: ["guide", 0], sampler: ["how", 0], sigmas: ["steps", 0], latent_image: ["empty", 0] } },
    out: { class_type: "VAEDecode", inputs: { samples: ["draw", 0], vae: ["vae", 0] } },
    save: { class_type: "PreviewImage", inputs: { images: ["out", 0] } },
  });
}

/**
 * Step 2: the shape. ComfyUI's official Pixal3D workflow without its colour half (a print has no texture), so it
 * needs less of the GPU. `drawn`: sides drawn flat by the AI have almost no perspective (20 degrees, as the node advises). The solid is snapped back onto the shape it was made from (project_back 1, no smoothing):
 * measured 2026-12-22 on 0.8 mm grooves, that keeps 100% of their depth; without it 57%, and everything swells. `detail` 1536 is the workflow's own setting; 1024 is the retry when memory runs out.
 */
export function shapeWorkflow(views: { id: ViewId; file: string }[], seed: number, detail: 1536 | 1024 = 1536, drawn = false): Graph {
  const multi = views.length > 1;
  const g: Graph = {};
  for (const v of views) g[v.id] = { class_type: "LoadImage", inputs: { image: v.file } };
  const first = [views[0]!.id, 0];
  Object.assign(g, {
    vision: { class_type: "CLIPVisionLoader", inputs: { clip_name: PIXAL.vision } },
    moge: { class_type: "LoadMoGeModel", inputs: { model_name: PIXAL.moge } },
    depth: { class_type: "MoGeInference", inputs: { moge_model: ["moge", 0], image: first, resolution_level: 9, fov_x_degrees: 0, batch_size: 4, force_projection: true, apply_mask: true, refine_steps: 3 } },
    fov: { class_type: "MoGeGeometryToFOV", inputs: { moge_geometry: ["depth", 0], axis: "horizontal", unit: "degrees" } },
    look: multi
      ? { class_type: "Pixal3DMultiViewConditioning", inputs: { clip_vision_model: ["vision", 0], fov: drawn ? 20 : ["fov", 0], ...Object.fromEntries(views.map((v) => [v.id, [v.id, 0]])) } }
      : { class_type: "Pixal3DConditioning", inputs: { clip_vision_model: ["vision", 0], image: first, camera_angle_x: ["fov", 0] } },
    model: { class_type: "UNETLoader", inputs: { unet_name: multi ? PIXAL.multi : PIXAL.single, weight_dtype: "default" } },
    vae: { class_type: "VAELoader", inputs: { vae_name: PIXAL.vae } },
    cfgA: { class_type: "CFGOverride", inputs: { model: ["model", 0], cfg: 1, start_percent: 0.667, end_percent: 1 } },
    rescaleA: { class_type: "RescaleCFG", inputs: { model: ["cfgA", 0], multiplier: 0.7 } },
    shiftA: { class_type: "ModelSamplingSD3", inputs: { model: ["rescaleA", 0], shift: 5 } },
    cfgB: { class_type: "CFGOverride", inputs: { model: ["model", 0], cfg: 1, start_percent: 0.769, end_percent: 1 } },
    modelB: { class_type: "RescaleCFG", inputs: { model: ["cfgB", 0], multiplier: 0.5 } },
    empty: { class_type: "EmptyTrellis2LatentStructure", inputs: { batch_size: 1 } },
    rough: { class_type: "KSampler", inputs: { model: ["shiftA", 0], positive: ["look", 0], negative: ["look", 1], latent_image: ["empty", 0], seed, steps: 12, cfg: 7.5, sampler_name: "euler", scheduler: "normal", denoise: 1 } },
    voxel: { class_type: "VaeDecodeStructureTrellis2", inputs: { samples: ["rough", 0], vae: ["vae", 0], resolution: "32" } },
    stage: { class_type: "Trellis2ShapeStage", inputs: { positive: ["look", 0], negative: ["look", 1], voxel: ["voxel", 0] } },
    shape: { class_type: "KSampler", inputs: { model: ["modelB", 0], positive: ["stage", 0], negative: ["stage", 1], latent_image: ["stage", 2], seed, steps: 20, cfg: 7.5, sampler_name: "euler", scheduler: "normal", denoise: 1 } },
    up: { class_type: "Trellis2UpsampleStage", inputs: { positive: ["stage", 0], negative: ["stage", 1], shape_latent: ["shape", 0], vae: ["vae", 0], target_resolution: detail } },
    fine: { class_type: "KSampler", inputs: { model: ["modelB", 0], positive: ["up", 0], negative: ["up", 1], latent_image: ["up", 2], seed, steps: 12, cfg: 7.5, sampler_name: "euler", scheduler: "simple", denoise: 1 } },
    mesh: { class_type: "VaeDecodeShapeTrellis", inputs: { samples: ["fine", 0], vae: ["vae", 0] } },
    solid: { class_type: "RemeshMesh", inputs: { mesh: ["mesh", 0], resolution: detail === 1536 ? 768 : 512, sign_mode: "solid", "sign_mode.fill": 20, "sign_mode.qef": false, band: 1, project_back: 1, fix_poles: false, smooth_iters: 0, drop_small_components: 0.01, precluster_max_verts: 20000000 } },
    save: { class_type: "SaveGLB", inputs: { mesh: ["solid", 0], filename_prefix: "3d/og-print" } },
  });
  return g;
}

export type OutFile = { filename: string; subfolder: string; type: string };

/** Files one node saved (masks by node id, or the GLB under "3d"). Pure + tested. */
export function nodeFiles(history: unknown, promptId: string, node: string): OutFile[] {
  const out = (history as Record<string, { outputs?: Record<string, Record<string, unknown>> }> | null)?.[promptId]?.outputs?.[node];
  return Object.values(out ?? {})
    .flatMap((v) => (Array.isArray(v) ? v : []))
    .filter((f): f is OutFile => !!f && typeof f === "object" && "filename" in f)
    .map((f) => ({ filename: f.filename, subfolder: f.subfolder ?? "", type: f.type ?? "output" }));
}

export type Box = { x: number; y: number; w: number; h: number };

/** Where the object is in a mask (grey RGBA pixels). Null when nothing (or everything) was found. Pure + tested. */
export function maskBox(px: ArrayLike<number>, w: number, h: number): Box | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (px[(y * w + x) * 4]! > 127) {
        n++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  if (n < w * h * 0.005 || n > w * h * 0.98) return null;
  return { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Is the object cut off by the photo's edge? Then the model would be cut off too. */
export function touchesEdge(b: Box, w: number, h: number): boolean {
  const m = Math.max(2, Math.round(Math.min(w, h) * 0.004));
  return b.x < m || b.y < m || b.x + b.w > w - m || b.y + b.h > h - m;
}

/**
 * Frame every photo the way Pixal3D was taught: square, centred, the object filling 1/1.1 of it, and the SAME scale
 * in every view. An object is equally tall from every side, so views are matched by height; cropping each photo on
 * its own would stretch anything wider than tall. Pure + tested.
 */
export function frameViews(boxes: Box[], size = 1024, pad = 1.1): { scale: number; dx: number; dy: number }[] {
  const widest = Math.max(1, ...boxes.map((b) => b.w / b.h));
  const tall = size / pad / widest;
  return boxes.map((b) => {
    const scale = tall / b.h;
    return { scale, dx: size / 2 - (b.x + b.w / 2) * scale, dy: size / 2 - (b.y + b.h / 2) * scale };
  });
}

export const outOfMemory = (error: string) => /ran out of memory|out of memory|not enough memory|DefaultCPUAllocator/i.test(error);

/** Under this it doesn't look like the photos (MATCH_LOW in og_print.py; good prints measured 0.75 to 0.93, a wrong one 0.27). */
export const MATCH_LOW = 0.55;
/** Printable, but not like the photos: never call it ready. Pure + tested. */
export const looksWrong = (report: PrintReport, match: number | null) => report.ok && (report.unlike === true || (match !== null && match < MATCH_LOW));

/** What the print check reports (og_print.py). */
export type PrintReport = {
  ok: boolean;
  status: "ready" | "blocked";
  reasons: string[];
  notes: string[];
  size_mm?: number[];
  volume_cm3?: number;
  thinnest_mm?: number;
  min_height_mm?: number;
  max_height_mm?: number;
  supports?: boolean;
  /** How well its outline fits the photos, 0 to 1. */
  match?: number;
  /** Printable, but it doesn't look like the photos (kit 1.9.58). */
  unlike?: boolean;
  printer?: PrinterId;
};
export type PrintJob = { id: string; state: "running" | "done"; step?: string; report?: PrintReport; error?: string };
export type PrintSetup = {
  comfy: boolean;
  tools: boolean;
  models: boolean;
  missing_gb: number;
  free_gb: number;
  setting_up: boolean;
  /** Kit 1.9.15 and newer: knows the H3C, colours, textures and bases. */
  style?: boolean;
  /** Kit 1.9.42 and newer: holds the shape to the real object's size and draws missing sides. */
  real?: boolean;
  /** The photo editor's files are there. */
  edit?: boolean;
  progress?: { step?: string; done_mb?: number; total_mb?: number; error?: string };
  error?: string;
};

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((res, rej) => {
    if (signal?.aborted) return rej(new Error("Stopped"));
    const t = setTimeout(res, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), rej(new Error("Stopped"))), { once: true });
  });

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(d.error || (r.status === 404 ? "This computer's kit is still updating. Try again in a few minutes." : `The drive answered ${r.status}`));
  return d;
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export type PrintFile = "model.stl" | "model.3mf" | "preview.stl" | `view-${ViewId}.png`;
export const getSetup = (base: string) => getJson<PrintSetup>(`${base}/og/print/setup`);
export const startSetup = (base: string) => getJson<PrintSetup>(`${base}/og/print/setup`, post({}));

/** Check, repair and size a finished model on the beast machine; resolves with the report. */
export async function checkModel(
  base: string,
  model: { url: string } | { comfy: OutFile },
  heightMm: number,
  printer: PrinterId,
  onStep: (s: string) => void,
  signal?: AbortSignal,
  session?: string,
  real?: RealSize | null,
): Promise<{ id: string; report: PrintReport }> {
  return printJob(base, { ...model, height_mm: heightMm, printer, session, ...(real ? { real } : {}) }, onStep, signal);
}

/**
 * Kit 1.9.28: the Pocket 4 makes the whole model itself (cut-out, shape tries, check), so the phone or laptop that
 * asked can sleep or close; Job history and the chat open the finished model on any device.
 */
export type RealSize = [number, number, number] | [number, number, number][];
export type MakeBody = {
  photos: { id: ViewId; file: string; cut: string; label: string; drawn?: boolean; mirror?: boolean }[];
  /** Sides to draw first (kit 1.9.42). */
  draw?: { id: ViewId; label: string; file: string; graphs: Graph[] }[];
  /** The real object's width, length and height in mm: one typed size, or the AI's answers to weigh. */
  real?: RealSize | null;
  /** The print must be car shaped and stand on four wheels (kit 1.9.52). */
  car?: boolean;
  /** The better plan for a queued job: missing sides drawn first, when that computer has the photo editor (kit 1.9.52). */
  drawn?: MakeBody;
  cutout: Graph;
  shapes: Graph[][];
  height_mm: number;
  printer: PrinterId;
};
export const makeModel = (base: string, make: MakeBody, onStep: (s: string) => void, signal?: AbortSignal, session?: string) =>
  printJob(base, { make, session }, onStep, signal);

/** Build the coloured, textured, based version of a model that passed. */
export const styleModel = (base: string, style: StyleBody, onStep: (s: string) => void, signal?: AbortSignal, session?: string) => printJob(base, { style, session }, onStep, signal);

async function printJob(base: string, body: unknown, onStep: (s: string) => void, signal?: AbortSignal): Promise<{ id: string; report: PrintReport }> {
  const { id } = await getJson<{ id: string }>(`${base}/og/print`, post(body));
  let misses = 0;
  for (;;) {
    await sleep(1500, signal);
    try {
      const j = await getJson<PrintJob>(`${base}/og/print/${id}`);
      misses = 0;
      if (j.state === "done" && j.report) return { id, report: j.report };
      onStep(j.step ?? "Checking");
    } catch (e) {
      if (++misses > 20) throw e; // about 30 seconds without an answer
    }
  }
}

/** Load one of a job's files, signed in when the drive is reached over the internet. */
export async function printFile(base: string, id: string, name: PrintFile): Promise<Blob> {
  const r = await fetch(`${base}/og/print/${id}/${name}`);
  if (!r.ok) throw new Error("The file didn't load. Try again.");
  return r.blob();
}

/**
 * Look for a finished model on the owner's computers, the Pocket 4 (where models are made) first. Needs no
 * graphics card, so it works undocked, in game mode and from the phone. Null: none of them has it.
 */
export async function findPrint(peers: Peer[], id: string, path = ""): Promise<Response | null> {
  let last: Error | null = null;
  for (const p of [...peers].sort((a, b) => Number(b.id === "pocket") - Number(a.id === "pocket"))) {
    try {
      const r = await peerFetch(p, `/og/print/${id}${path}`);
      if (r.ok) return r;
      if (r.status !== 404 && p.id === "pocket") last = new Error("The computer with this model didn't answer. Try again.");
    } catch {
      if (p.id === "pocket") last = new Error("The computer with this model didn't answer. Try again.");
    }
  }
  if (last) throw last;
  return null;
}

/** The Meshy backup, through the hub (D.EV sign-in; the key stays there). */
const HUB = "https://zqwngcndkxgxuwqyxihi.supabase.co/functions/v1/forge-meshy";
export async function meshyModel(token: string, images: string[], onProgress: (pct: number) => void, signal?: AbortSignal): Promise<string> {
  const call = <T,>(body: unknown) =>
    getJson<T>(HUB, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const { task_id } = await call<{ task_id: string }>({ action: "start", images });
  let misses = 0;
  for (;;) {
    await sleep(4000, signal);
    let s: { status: string; progress: number; glb?: string; error?: string };
    try {
      s = await call({ action: "status", task_id });
      misses = 0;
    } catch (e) {
      if (++misses > 15) throw e;
      continue;
    }
    if (s.status === "SUCCEEDED" && s.glb) return s.glb;
    if (s.status === "FAILED" || s.status === "CANCELED") throw new Error(`Meshy couldn't make it${s.error ? `: ${s.error}` : ""}. Failed models don't use credits.`);
    onProgress(s.progress);
  }
}

/** Wait for a ComfyUI job; returns its history (unlike watchRender it doesn't expect a picture). */
export async function waitComfy(base: string, promptId: string, onTick: () => void, signal?: AbortSignal): Promise<{ history: unknown; error?: string }> {
  const root = base.replace(/\/$/, "");
  let missing = 0;
  let unreachable = 0;
  for (;;) {
    await sleep(1500, signal);
    try {
      const history = await getJson<unknown>(`${root}/history/${promptId}`);
      const h = readHistory(history, promptId);
      if (h.error) return { history, error: h.error };
      if (h.finished) return { history };
      const q = await getJson<{ queue_running?: unknown[][]; queue_pending?: unknown[][] }>(`${root}/queue`);
      const there = [...(q.queue_running ?? []), ...(q.queue_pending ?? [])].some((j) => j[1] === promptId);
      missing = there ? 0 : missing + 1;
      unreachable = 0;
    } catch {
      unreachable++;
    }
    if (missing > 20) return { history: null, error: "ComfyUI lost this job (it may have restarted). Try again." };
    if (unreachable > 80) return { history: null, error: "ComfyUI stopped answering. Check the laptop is on and docked." };
    onTick();
  }
}

/**
 * What a failed `/comfy` call means. The drive answers 503 with `{forge_off}` or `{state, detail}` when ComfyUI isn't
 * up, and starts it by itself (its keeper). `wait` = it's starting or the link blinked, so check again. Pure + tested.
 */
export function comfyWaitVerdict(status: number | null, body: unknown): { wait: true } | { wait: false; error: string } {
  const b = (body ?? {}) as { forge_off?: boolean; state?: string; detail?: string; error?: unknown };
  if (status === 401 || status === 403)
    return { wait: false, error: "This device isn't signed in to the Pocket 4 any more. Sign in again with your D.EV account, then try again." };
  if (b.forge_off) return { wait: false, error: "The Pocket 4 is in game mode. Press FORGE ON (Settings, Machines), then try again." };
  switch (b.state) {
    case "needs_dock":
      return { wait: false, error: "The Pocket 4 isn't docked to the RTX 5080 right now. Dock it: ComfyUI starts by itself within a minute." };
    case "not_installed":
      return { wait: false, error: "ComfyUI isn't on the Pocket 4's drive yet. Run the 1-click setup on the docked Pocket 4." };
    case "crashed":
      return {
        wait: false,
        error: `ComfyUI keeps stopping on the Pocket 4.${b.detail ? ` Last error: ${String(b.detail).slice(0, 240)}` : ""} It tries again by itself in a few minutes.`,
      };
  }
  return { wait: true };
}

/** How long Print 3D waits for ComfyUI to start (the drive gives it 150 s before calling it stuck). */
export const COMFY_WAIT_MS = 180_000;

/**
 * ComfyUI's node list, waiting while the Pocket 4 starts it (instead of failing on the first try).
 * `onWait(seconds)` reports the wait so the screen can say so.
 */
export async function waitForComfy(
  comfy: string,
  opts: { signal?: AbortSignal; onWait?: (seconds: number) => void; timeoutMs?: number; pollMs?: number; fetchFn?: typeof fetch } = {},
): Promise<unknown> {
  const get = opts.fetchFn ?? ((u: string, i?: RequestInit) => fetch(u, i));
  const started = Date.now();
  for (;;) {
    let status: number | null = null;
    let body: unknown = null;
    try {
      const r = await get(`${comfy}/object_info`, { signal: opts.signal ?? null });
      if (r.ok) return await r.json();
      status = r.status;
      body = await r.json().catch(() => null);
    } catch (e) {
      if (opts.signal?.aborted) throw e;
    }
    const v = comfyWaitVerdict(status, body);
    if (!v.wait) throw new Error(v.error);
    const waited = Date.now() - started;
    if (waited >= (opts.timeoutMs ?? COMFY_WAIT_MS))
      throw new Error("ComfyUI on the Pocket 4 didn't start within 3 minutes. Check the Pocket 4 is on and docked, then try again.");
    opts.onWait?.(Math.round(waited / 1000));
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, opts.pollMs ?? 5000);
      opts.signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
    });
    if (opts.signal?.aborted) throw new DOMException("Stopped", "AbortError");
  }
}

// ── The Intel PC's job inbox (kit 1.9.31; the owner, 2026-12-24: "Intel should receive every job and hold it in a
// queue to distribute it to gpu when docked"). With the RTX 5080 away, Print 3D sends the photos and the plan to the
// always-on Intel PC, which hands them to the Pocket 4 the moment it's docked. Nothing goes to a paid service.

export type QueuedJob = {
  id: string;
  kind: "print" | "video" | "image";
  title: string;
  state: "waiting" | "sending" | "sent" | "done" | "failed" | "cancelled";
  note?: string;
  created?: number;
  sent_to?: string | null;
  print_id?: string | null;
  error?: string | null;
  position?: number;
};

/** The photo names ComfyUI keeps for a queued job (it uploads with overwrite, so the name stays). */
export const queuePhotoName = (stamp: string, view: string) => `og-print-${stamp}-${view}.png`;

/** What the Intel PC is told: the same plan the Pocket 4 runs, plus the photos as PNG (base64). */
export function queueBody(o: {
  title: string;
  stamp: string;
  photos: { id: ViewId; label: string; png: string }[];
  tries: number;
  height_mm: number;
  printer: string;
  real?: RealSize | null;
  seed?: () => number;
  car?: boolean;
  drawn?: MakeBody | null;
  /** The job history id the Pocket files this under (Forge #49): the same kind of id `leadJob` uses. */
  session?: string;
  /** The photos the plain plan builds from: the ones of the same object (`sameObject`), as the immediate route does. */
  keep?: ViewId[];
}) {
  const seed = o.seed ?? (() => Math.floor(Math.random() * 2 ** 31));
  const kept = o.photos.filter((p) => !o.keep || o.keep.includes(p.id));
  const planned = kept.length ? kept : o.photos;
  const files = planned.map((p) => queuePhotoName(o.stamp, p.id));
  const sides = planned.map((p) => ({ id: p.id, file: `og-print-${o.stamp}-${p.id}-cut.png` }));
  const shapes = Array.from({ length: o.tries }, () => {
    const s = seed();
    return [shapeWorkflow(sides, s, 1536), shapeWorkflow(sides, s, 1024)];
  });
  return {
    kind: "print" as const,
    title: o.title,
    ...(o.session ? { session: o.session } : {}),
    photos: o.photos.map((p) => ({ name: queuePhotoName(o.stamp, p.id), png: p.png })),
    make: {
      photos: planned.map((p, i) => ({ id: p.id, file: files[i]!, cut: sides[i]!.file, label: p.label })),
      cutout: cutoutWorkflow(files),
      shapes,
      height_mm: o.height_mm,
      printer: o.printer,
      ...(o.real ? { real: o.real } : {}),
      ...(o.car ? { car: true } : {}),
      ...(o.drawn ? { drawn: o.drawn } : {}),
    },
  };
}

/** A picture for the job list: the ComfyUI graph as it would have been sent, and the id its result is filed under. */
export const imageQueueBody = (o: { title: string; graph: Record<string, unknown>; session: string }) => ({ kind: "image" as const, title: o.title.slice(0, 120), session: o.session, graph: o.graph });

export async function sendToQueue(intel: string, body: ReturnType<typeof queueBody> | ReturnType<typeof imageQueueBody>, fetchFn: typeof fetch = fetch): Promise<QueuedJob> {
  const r = await fetchFn(`${intel}/og/queue`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const d = (await r.json().catch(() => ({}))) as QueuedJob & { error?: string };
  if (r.status === 404 || r.status === 503) throw new Error("The Intel PC hasn't got the job inbox yet. It updates itself within 30 minutes: try again then.");
  if (/^kind must be/.test(d.error ?? "")) throw new Error("The job list can't take pictures yet. It updates itself within 30 minutes: try again then.");
  if (!r.ok) throw new Error(d.error || "The Intel PC didn't take the job. Try again.");
  return d;
}

export async function listQueue(intel: string, fetchFn: typeof fetch = fetch): Promise<QueuedJob[]> {
  const r = await fetchFn(`${intel}/og/queue`).catch(() => null);
  if (!r?.ok) return [];
  const d = (await r.json().catch(() => ({}))) as { jobs?: QueuedJob[] };
  return Array.isArray(d.jobs) ? d.jobs : [];
}

export async function cancelQueued(intel: string, id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  const r = await fetchFn(`${intel}/og/queue/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error || "It couldn't be cancelled.");
}

/** A job the Intel couldn't hand over goes back in line, with its photos (Forge #46). */
export async function retryQueued(intel: string, id: string, fetchFn: typeof fetch = fetch): Promise<QueuedJob> {
  const r = await fetchFn(`${intel}/og/queue/${encodeURIComponent(id)}/retry`, { method: "POST" });
  const d = (await r.json().catch(() => ({}))) as QueuedJob & { error?: string };
  if (!r.ok) throw new Error(d.error || "It couldn't be tried again.");
  return d;
}

/** One line about a queued job, in plain words. */
export function queueLine(j: QueuedJob): string {
  if (j.state === "waiting") return `Waiting for the RTX 5080${j.position ? ` (number ${j.position} in line)` : ""}`;
  if (j.state === "sending") return "Sending it to the Pocket 4";
  if (j.state === "sent") return "Being made on the Pocket 4";
  if (j.state === "done") return "Finished";
  if (j.state === "failed") return j.error ? `Couldn't be handed over: ${j.error}` : "Couldn't be handed over";
  return "Cancelled";
}
