import { readHistory } from "./comfy-progress";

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
  { id: "fdm", label: "Filament (FDM)", hint: "Walls 1 mm or thicker" },
  { id: "sla", label: "Resin (SLA)", hint: "Walls 0.8 mm or thicker" },
] as const;
export type PrinterId = (typeof PRINTERS)[number]["id"];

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

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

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

/**
 * Step 2: the shape. ComfyUI's official Pixal3D workflow without its colour half (a print has no texture), so it
 * needs less of the GPU. `detail` 1536 is the workflow's own setting; 1024 is the retry when memory runs out.
 */
export function shapeWorkflow(views: { id: ViewId; file: string }[], seed: number, detail: 1536 | 1024 = 1536): Graph {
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
      ? { class_type: "Pixal3DMultiViewConditioning", inputs: { clip_vision_model: ["vision", 0], fov: ["fov", 0], ...Object.fromEntries(views.map((v) => [v.id, [v.id, 0]])) } }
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
    solid: { class_type: "RemeshMesh", inputs: { mesh: ["mesh", 0], resolution: detail === 1536 ? 768 : 512, sign_mode: "solid", "sign_mode.fill": 20, "sign_mode.qef": false, band: 1, project_back: 0, fix_poles: false, smooth_iters: 3, drop_small_components: 0.01, precluster_max_verts: 20000000 } },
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

export const outOfMemory = (error: string) => /ran out of memory|out of memory/i.test(error);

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
  supports?: boolean;
};
export type PrintJob = { id: string; state: "running" | "done"; step?: string; report?: PrintReport; error?: string };
export type PrintSetup = {
  comfy: boolean;
  tools: boolean;
  models: boolean;
  missing_gb: number;
  free_gb: number;
  setting_up: boolean;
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
): Promise<{ id: string; report: PrintReport }> {
  const { id } = await getJson<{ id: string }>(`${base}/og/print`, post({ ...model, height_mm: heightMm, printer }));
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
export async function printFile(base: string, id: string, name: "model.stl" | "model.3mf" | "preview.stl"): Promise<Blob> {
  const r = await fetch(`${base}/og/print/${id}/${name}`);
  if (!r.ok) throw new Error("The file didn't load. Try again.");
  return r.blob();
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
