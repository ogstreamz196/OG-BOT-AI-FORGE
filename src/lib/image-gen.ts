/**
 * Image Studio engine — a real local text-to-image pipeline on top of ComfyUI,
 * designed to beat a cloud tool like Midjourney on control while staying 100%
 * offline. Pure helpers (prompt building, style presets, workflow graph,
 * response parsing) are unit-tested; the thin HTTP client degrades gracefully.
 *
 * The quality edge over a black-box cloud generator comes from:
 *  - LLM prompt enhancement (a local model rewrites a short idea into a rich,
 *    camera/lighting-aware prompt),
 *  - curated style presets with matched positive/negative/cfg/steps,
 *  - full manual control (sampler, scheduler, cfg, steps, seed, batch, size),
 *  - reproducible seeds + one-click variations and reuse.
 */

export { pingComfy, queueComfy } from "./music-video";

export type StylePreset = {
  id: string;
  name: string;
  /** Appended to the user prompt. */
  suffix: string;
  /** Added to the negative prompt. */
  negative: string;
  cfg: number;
  steps: number;
};

const BASE_NEGATIVE =
  "blurry, low quality, lowres, jpeg artifacts, watermark, signature, text, deformed, bad anatomy, extra limbs, disfigured, out of frame, cropped";

export const STYLE_PRESETS: StylePreset[] = [
  {
    id: "cinematic",
    name: "Cinematic",
    suffix:
      "cinematic film still, dramatic volumetric lighting, shallow depth of field, 35mm, color graded, highly detailed, 8k, award-winning photography",
    negative: `${BASE_NEGATIVE}, cartoon, illustration, flat lighting`,
    cfg: 6.5,
    steps: 32,
  },
  {
    id: "photoreal",
    name: "Photoreal",
    suffix:
      "ultra realistic photograph, natural lighting, sharp focus, physically based rendering, skin texture detail, shot on DSLR, 50mm f/1.8, 8k",
    negative: `${BASE_NEGATIVE}, painting, drawing, cartoon, 3d render, plastic skin`,
    cfg: 5,
    steps: 36,
  },
  {
    id: "anime",
    name: "Anime",
    suffix:
      "anime key visual, vibrant cel shading, clean line art, studio-quality, detailed eyes, dynamic composition, trending pixiv",
    negative: `${BASE_NEGATIVE}, photorealistic, 3d, realistic skin`,
    cfg: 7,
    steps: 28,
  },
  {
    id: "render3d",
    name: "3D Render",
    suffix:
      "octane render, 3d, subsurface scattering, global illumination, ray tracing, ultra detailed materials, studio lighting, cinema4d, 8k",
    negative: `${BASE_NEGATIVE}, flat, 2d, sketch`,
    cfg: 7,
    steps: 30,
  },
  {
    id: "concept",
    name: "Concept Art",
    suffix:
      "digital concept art, matte painting, epic scale, dramatic atmosphere, intricate detail, artstation trending, by greg rutkowski style lighting",
    negative: `${BASE_NEGATIVE}, snapshot, amateur`,
    cfg: 7.5,
    steps: 30,
  },
  {
    id: "neon",
    name: "Neon / Cyberpunk",
    suffix:
      "cyberpunk, neon lighting, rain-soaked streets, reflective surfaces, moody atmosphere, high contrast, cinematic, blade runner aesthetic, 8k",
    negative: `${BASE_NEGATIVE}, daylight, flat colors`,
    cfg: 7,
    steps: 30,
  },
  {
    id: "product",
    name: "Product Shot",
    suffix:
      "professional product photography, studio softbox lighting, seamless background, crisp reflections, high detail, commercial, 8k",
    negative: `${BASE_NEGATIVE}, busy background, clutter, people`,
    cfg: 6,
    steps: 30,
  },
  {
    id: "portrait",
    name: "Portrait",
    suffix:
      "stunning portrait, soft rembrandt lighting, bokeh background, detailed eyes and skin, 85mm lens, professional headshot, 8k",
    negative: `${BASE_NEGATIVE}, extra fingers, bad hands, asymmetric eyes`,
    cfg: 5.5,
    steps: 34,
  },
  {
    id: "none",
    name: "Raw (no style)",
    suffix: "",
    negative: BASE_NEGATIVE,
    cfg: 7,
    steps: 25,
  },
];

export function styleById(id: string): StylePreset {
  return STYLE_PRESETS.find((s) => s.id === id) ?? STYLE_PRESETS[STYLE_PRESETS.length - 1]!;
}

export type Aspect = { id: string; label: string; width: number; height: number };

/** SDXL-friendly resolutions (≈1 megapixel) so quality stays high at each ratio. */
export const ASPECTS: Aspect[] = [
  { id: "1:1", label: "Square 1:1", width: 1024, height: 1024 },
  { id: "3:2", label: "Landscape 3:2", width: 1216, height: 832 },
  { id: "2:3", label: "Portrait 2:3", width: 832, height: 1216 },
  { id: "16:9", label: "Wide 16:9", width: 1344, height: 768 },
  { id: "9:16", label: "Tall 9:16", width: 768, height: 1344 },
  { id: "4:5", label: "Photo 4:5", width: 896, height: 1152 },
];

export function aspectById(id: string): Aspect {
  return ASPECTS.find((a) => a.id === id) ?? ASPECTS[0]!;
}

export const SAMPLERS = [
  "dpmpp_2m",
  "dpmpp_2m_sde",
  "dpmpp_sde",
  "euler",
  "euler_ancestral",
  "ddim",
  "uni_pc",
];
export const SCHEDULERS = ["karras", "normal", "exponential", "sgm_uniform", "simple"];

export type Arch = "sdxl" | "flux" | "zimage";

/** For FLUX.2 Klein, `clipT5` holds its Qwen-3 text encoder and `clipL` is unused. */
export type FluxComponents = { unet: string; clipT5: string; clipL: string; vae: string };

/**
 * FLUX.2 (Klein, installed by Print 3D as its photo editor) shares only the name with FLUX.1: it needs its own text
 * encoder, VAE and workflow. Mixed up, ComfyUI stops with "mat1 and mat2 shapes cannot be multiplied".
 */
export const isFlux2 = (f: string) => /flux[._-]?2|klein/i.test(f);
const isFlux1 = (f: string) => /flux/i.test(f) && !isFlux2(f);

export type GenOpts = {
  prompt: string;
  styleId: string;
  negative?: string;
  checkpoint?: string;
  width: number;
  height: number;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  seed: number;
  batch: number;
  /** Which model architecture to build the graph for. Defaults to sdxl. */
  arch?: Arch;
  /** Flux component files (required when arch === "flux"). */
  flux?: FluxComponents;
  /** Load the diffusion model in 8-bit (halves VRAM: full Flux dev fits 16 GB). */
  weightDtype?: "default" | "fp8_e4m3fn";
  /** Z-Image Turbo files (required when arch === "zimage"). */
  zimage?: { unet: string; clip: string; vae: string };
};

/** Combine the user prompt with the chosen style into final positive/negative text. */
export function buildPrompt(
  prompt: string,
  styleId: string,
  extraNegative?: string,
): { positive: string; negative: string } {
  const style = styleById(styleId);
  const positive = [prompt.trim(), style.suffix].filter(Boolean).join(", ");
  const negative = [style.negative, extraNegative?.trim()].filter(Boolean).join(", ");
  return { positive, negative };
}

/** A random 15-digit-ish seed. */
export function randomSeed(): number {
  return Math.floor(Math.random() * 1_000_000_000_000);
}

const clampBatch = (n: number) => Math.max(1, Math.min(8, n));

/** Standard SDXL / SD checkpoint txt2img graph. */
function sdxlWorkflow(opts: GenOpts): Record<string, unknown> {
  const { positive, negative } = buildPrompt(opts.prompt, opts.styleId, opts.negative);
  const ckpt = opts.checkpoint || "sd_xl_base_1.0.safetensors";
  return {
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: ckpt } },
    "5": {
      class_type: "EmptyLatentImage",
      inputs: { width: opts.width, height: opts.height, batch_size: clampBatch(opts.batch) },
    },
    "6": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["4", 1] } },
    "7": { class_type: "CLIPTextEncode", inputs: { text: negative, clip: ["4", 1] } },
    "3": {
      class_type: "KSampler",
      inputs: {
        seed: opts.seed,
        steps: opts.steps,
        cfg: opts.cfg,
        sampler_name: opts.sampler,
        scheduler: opts.scheduler,
        denoise: 1,
        model: ["4", 0],
        positive: ["6", 0],
        negative: ["7", 0],
        latent_image: ["5", 0],
      },
    },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } },
    "9": { class_type: "SaveImage", inputs: { filename_prefix: "ogbot", images: ["8", 0] } },
  };
}

/**
 * Flux (dev/schnell) txt2img graph: separate UNET + dual CLIP (t5xxl + clip_l)
 * + VAE, with FluxGuidance and cfg fixed at 1 (Flux uses distilled guidance,
 * not classic CFG). The user's `cfg` slider drives the guidance value instead.
 */
function fluxWorkflow(opts: GenOpts): Record<string, unknown> {
  const { positive } = buildPrompt(opts.prompt, opts.styleId, opts.negative);
  const f = opts.flux ?? {
    unet: "flux1-dev.safetensors",
    clipT5: "t5xxl_fp16.safetensors",
    clipL: "clip_l.safetensors",
    vae: "ae.safetensors",
  };
  const guidance = opts.cfg > 1 ? opts.cfg : 3.5;
  return {
    "12": {
      class_type: "UNETLoader",
      inputs: { unet_name: f.unet, weight_dtype: opts.weightDtype ?? "default" },
    },
    "11": {
      class_type: "DualCLIPLoader",
      inputs: { clip_name1: f.clipT5, clip_name2: f.clipL, type: "flux" },
    },
    "10": { class_type: "VAELoader", inputs: { vae_name: f.vae } },
    "5": {
      class_type: "EmptySD3LatentImage",
      inputs: { width: opts.width, height: opts.height, batch_size: clampBatch(opts.batch) },
    },
    "6": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["11", 0] } },
    "33": { class_type: "CLIPTextEncode", inputs: { text: "", clip: ["11", 0] } },
    "22": {
      class_type: "FluxGuidance",
      inputs: { conditioning: ["6", 0], guidance },
    },
    "3": {
      class_type: "KSampler",
      inputs: {
        seed: opts.seed,
        steps: opts.steps,
        cfg: 1,
        sampler_name: opts.sampler,
        scheduler: opts.scheduler,
        denoise: 1,
        model: ["12", 0],
        positive: ["22", 0],
        negative: ["33", 0],
        latent_image: ["5", 0],
      },
    },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["10", 0] } },
    "9": { class_type: "SaveImage", inputs: { filename_prefix: "ogbot", images: ["8", 0] } },
  };
}

/**
 * FLUX.2 Klein 4B graph, as in ComfyUI's official template: Qwen-3 4B text encoder (flux2), its own VAE and scheduler,
 * 4 steps, CFG 1. Settings saved when Klein was taken for FLUX.1 (T5, ae, 20 steps) are put right here.
 */
function flux2Workflow(opts: GenOpts, f: FluxComponents): Record<string, unknown> {
  const { positive } = buildPrompt(opts.prompt, opts.styleId, opts.negative);
  const own = /qwen/i.test(f.clipT5);
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: f.unet, weight_dtype: own ? (opts.weightDtype ?? "default") : "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: own ? f.clipT5 : "qwen_3_4b.safetensors", type: "flux2", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: isFlux2(f.vae) ? f.vae : "flux2-vae.safetensors" } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["2", 0] } },
    "5": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["4", 0] } },
    "6": { class_type: "EmptyFlux2LatentImage", inputs: { width: opts.width, height: opts.height, batch_size: clampBatch(opts.batch) } },
    "7": { class_type: "Flux2Scheduler", inputs: { steps: own ? opts.steps : 4, width: opts.width, height: opts.height } },
    "8": { class_type: "RandomNoise", inputs: { noise_seed: opts.seed } },
    "9": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    "10": { class_type: "CFGGuider", inputs: { model: ["1", 0], positive: ["4", 0], negative: ["5", 0], cfg: 1 } },
    "11": {
      class_type: "SamplerCustomAdvanced",
      inputs: { noise: ["8", 0], guider: ["10", 0], sampler: ["9", 0], sigmas: ["7", 0], latent_image: ["6", 0] },
    },
    "12": { class_type: "VAEDecode", inputs: { samples: ["11", 0], vae: ["3", 0] } },
    "13": { class_type: "SaveImage", inputs: { filename_prefix: "ogbot", images: ["12", 0] } },
  };
}

/**
 * Z-Image Turbo graph, as in ComfyUI's official template: Qwen-3 4B text encoder (lumina2),
 * ModelSamplingAuraFlow shift 3, 8 steps, CFG 1, res_multistep + simple, zeroed negative.
 */
function zimageWorkflow(opts: GenOpts): Record<string, unknown> {
  const { positive } = buildPrompt(opts.prompt, opts.styleId, opts.negative);
  const z = opts.zimage ?? { unet: "z_image_turbo_bf16.safetensors", clip: "qwen_3_4b.safetensors", vae: "ae.safetensors" };
  return {
    "1": { class_type: "UNETLoader", inputs: { unet_name: z.unet, weight_dtype: opts.weightDtype ?? "default" } },
    "2": { class_type: "CLIPLoader", inputs: { clip_name: z.clip, type: "lumina2", device: "default" } },
    "3": { class_type: "VAELoader", inputs: { vae_name: z.vae } },
    "4": { class_type: "ModelSamplingAuraFlow", inputs: { model: ["1", 0], shift: 3 } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: positive, clip: ["2", 0] } },
    "6": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["5", 0] } },
    "7": { class_type: "EmptySD3LatentImage", inputs: { width: opts.width, height: opts.height, batch_size: clampBatch(opts.batch) } },
    "8": {
      class_type: "KSampler",
      inputs: {
        seed: opts.seed,
        steps: opts.steps,
        cfg: opts.cfg,
        sampler_name: opts.sampler,
        scheduler: opts.scheduler,
        denoise: 1,
        model: ["4", 0],
        positive: ["5", 0],
        negative: ["6", 0],
        latent_image: ["7", 0],
      },
    },
    "9": { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["3", 0] } },
    "10": { class_type: "SaveImage", inputs: { filename_prefix: "ogbot", images: ["9", 0] } },
  };
}

/** Build a complete ComfyUI txt2img API graph for the chosen architecture. */
export function txt2imgWorkflow(opts: GenOpts): Record<string, unknown> {
  if (opts.arch === "flux" && opts.flux && isFlux2(opts.flux.unet)) return flux2Workflow(opts, opts.flux);
  return opts.arch === "flux" ? fluxWorkflow(opts) : opts.arch === "zimage" ? zimageWorkflow(opts) : sdxlWorkflow(opts);
}

/** What a node is doing, in plain words (for the live status). */
export function nodeActivity(classType: string | undefined): string {
  const c = classType ?? "";
  if (/GenerateABC/.test(c)) return "Writing the tune and the chords";
  if (/AceMusic/.test(c)) return "Working out the performance";
  if (/DecodeAudio|SaveAudio/.test(c)) return "Finishing the song";
  if (/Loader/.test(c)) return "Loading models into the GPU";
  if (/CLIPTextEncode|Conditioning|FluxGuidance/.test(c)) return "Reading your prompt";
  if (/KSampler|Sampler/.test(c)) return "Rendering";
  if (/VAEDecode/.test(c)) return "Finishing the image";
  if (/SaveImage/.test(c)) return "Saving";
  return "Working";
}

export type ComfyImage = { filename: string; subfolder: string; type: string };

/** Parse a ComfyUI /history/{id} response into the output image descriptors. */
export function parseHistoryImages(history: unknown, promptId: string): ComfyImage[] {
  if (!history || typeof history !== "object") return [];
  const entry = (history as Record<string, unknown>)[promptId] as
    | { outputs?: Record<string, Partial<Record<"images" | "audio" | "video" | "gifs", ComfyImage[]>>> }
    | undefined;
  if (!entry?.outputs) return [];
  const out: ComfyImage[] = [];
  for (const node of Object.values(entry.outputs)) {
    for (const img of [node.images, node.audio, node.video, node.gifs].flatMap((l) => (Array.isArray(l) ? l : []))) {
      if (img && typeof img.filename === "string") {
        out.push({
          filename: img.filename,
          subfolder: img.subfolder ?? "",
          type: img.type ?? "output",
        });
      }
    }
  }
  return out;
}

/** The /view URL that serves a generated image. */
export function viewUrl(baseUrl: string, img: ComfyImage): string {
  const base = baseUrl.replace(/\/$/, "");
  const q = new URLSearchParams({
    filename: img.filename,
    subfolder: img.subfolder,
    type: img.type,
  });
  return `${base}/view?${q.toString()}`;
}

/** Parse ComfyUI /object_info into the list of installed checkpoints. */
export function parseCheckpoints(objectInfo: unknown): string[] {
  if (!objectInfo || typeof objectInfo !== "object") return [];
  const node = (objectInfo as Record<string, unknown>)["CheckpointLoaderSimple"] as
    | { input?: { required?: { ckpt_name?: unknown[] } } }
    | undefined;
  const names = node?.input?.required?.ckpt_name;
  if (Array.isArray(names) && Array.isArray(names[0])) {
    return (names[0] as unknown[]).filter((x): x is string => typeof x === "string");
  }
  return [];
}

/** Read a combo (dropdown) input's option list from a node's /object_info. */
export function parseNodeOptions(objectInfo: unknown, node: string, field: string): string[] {
  if (!objectInfo || typeof objectInfo !== "object") return [];
  const n = (objectInfo as Record<string, unknown>)[node] as
    | { input?: { required?: Record<string, unknown[]>; optional?: Record<string, unknown[]> } }
    | undefined;
  const slot = n?.input?.required?.[field] ?? n?.input?.optional?.[field];
  if (Array.isArray(slot) && Array.isArray(slot[0])) {
    return (slot[0] as unknown[]).filter((x): x is string => typeof x === "string");
  }
  return [];
}

/** Pick the first option matching any hint substring, else the first option. */
export function preferOption(options: string[], hints: string[]): string {
  for (const h of hints) {
    const hit = options.find((o) => o.toLowerCase().includes(h.toLowerCase()));
    if (hit) return hit;
  }
  return options[0] ?? "";
}

/** Instruction for the local LLM to turn a short idea into a rich image prompt. */
export function enhanceInstruction(idea: string, styleId: string): string {
  const style = styleById(styleId);
  return `You are an expert ${style.name !== "Raw (no style)" ? style.name.toLowerCase() + " " : ""}image-prompt engineer. Rewrite the user's idea into ONE vivid, concrete text-to-image prompt. Include subject, setting, lighting, mood, composition, lens/camera and rich visual detail. Output ONLY the prompt as a single line of comma-separated phrases — no quotes, no preamble, no explanation, max 70 words.
Idea: ${idea}`;
}

/** Clean an LLM prompt reply down to a single usable line. */
export function cleanEnhanced(text: string): string {
  let t = text.trim();
  const fence = t.match(/```[\s\S]*?```/);
  if (fence) t = fence[0].replace(/```/g, "").trim();
  // Drop a leading label like "Prompt:".
  t = t.replace(/^\s*(prompt|output)\s*[:\-]\s*/i, "");
  // Take the first non-empty line, strip wrapping quotes.
  const line = t.split("\n").map((l) => l.trim()).find(Boolean) ?? t;
  return line.replace(/^["'`]+|["'`]+$/g, "").trim();
}

// ── Thin ComfyUI client helpers that need polling ─────────────────────────

/** Fetch installed checkpoints (empty on failure). */
export async function fetchCheckpoints(baseUrl: string): Promise<string[]> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/object_info/CheckpointLoaderSimple`);
    if (!res.ok) return [];
    return parseCheckpoints(await res.json());
  } catch {
    return [];
  }
}

export type FluxDiscovery = {
  unets: string[];
  clips: string[];
  vaes: string[];
  /** Best-guess defaults for the four Flux components, or null if unavailable. */
  suggested: FluxComponents | null;
};

/** Discover Flux UNET / CLIP / VAE files from ComfyUI and suggest a sensible set. */
export async function fetchFluxComponents(baseUrl: string): Promise<FluxDiscovery> {
  const base = baseUrl.replace(/\/$/, "");
  const empty: FluxDiscovery = { unets: [], clips: [], vaes: [], suggested: null };
  try {
    const [u, c, v] = await Promise.all([
      fetch(`${base}/object_info/UNETLoader`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${base}/object_info/DualCLIPLoader`).then((r) => (r.ok ? r.json() : null)),
      fetch(`${base}/object_info/VAELoader`).then((r) => (r.ok ? r.json() : null)),
    ]);
    const unets = parseNodeOptions(u, "UNETLoader", "unet_name");
    const clips = parseNodeOptions(c, "DualCLIPLoader", "clip_name1");
    const vaes = parseNodeOptions(v, "VAELoader", "vae_name");
    const flux1 = unets.filter(isFlux1);
    const suggested =
      flux1.length && clips.length && vaes.length
        ? {
            unet: preferOption(flux1, ["flux1-dev", "flux1", "flux"]),
            clipT5: preferOption(clips, ["t5xxl", "t5"]),
            clipL: preferOption(clips, ["clip_l", "clip-l", "clip"]),
            vae: preferOption(vaes.filter((x) => !isFlux2(x)), ["ae.", "flux", "vae"]),
          }
        : null;
    return { unets, clips, vaes, suggested };
  } catch {
    return empty;
  }
}

/**
 * Poll /history/{promptId} until the render produces images or it times out.
 * Returns the image descriptors; empty array on timeout/failure.
 */
export async function waitForImages(
  baseUrl: string,
  promptId: string,
  opts?: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal },
): Promise<ComfyImage[]> {
  const base = baseUrl.replace(/\/$/, "");
  const timeoutMs = opts?.timeoutMs ?? 180_000;
  const intervalMs = opts?.intervalMs ?? 1200;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (opts?.signal?.aborted) return [];
    try {
      const init: RequestInit = {};
      if (opts?.signal) init.signal = opts.signal;
      const res = await fetch(`${base}/history/${promptId}`, init);
      if (res.ok) {
        const images = parseHistoryImages(await res.json(), promptId);
        if (images.length) return images;
      }
    } catch {
      /* keep polling */
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  return [];
}

/** Every model file ComfyUI can see, by loader. */
export type Inventory = { checkpoints: string[]; unets: string[]; clips: string[]; vaes: string[] };

export async function fetchInventory(baseUrl: string): Promise<Inventory> {
  const base = baseUrl.replace(/\/$/, "");
  const get = (node: string) =>
    fetch(`${base}/object_info/${node}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
  const [ck, un, dc, cl, va] = await Promise.all([get("CheckpointLoaderSimple"), get("UNETLoader"), get("DualCLIPLoader"), get("CLIPLoader"), get("VAELoader")]);
  return {
    checkpoints: parseNodeOptions(ck, "CheckpointLoaderSimple", "ckpt_name"),
    unets: parseNodeOptions(un, "UNETLoader", "unet_name"),
    clips: [...new Set([...parseNodeOptions(dc, "DualCLIPLoader", "clip_name1"), ...parseNodeOptions(cl, "CLIPLoader", "clip_name")])],
    vaes: parseNodeOptions(va, "VAELoader", "vae_name"),
  };
}

export type FamilyCheck = {
  id: "sdxl" | "flux" | "zimage";
  label: string;
  ready: boolean;
  /** Files still needed: what to download and which ComfyUI/models/ folder it goes in. */
  missing: { file: string; folder: string }[];
  /** Whether Image Studio can render it yet (Z-Image is detected only). */
  supported: boolean;
};

const has = (list: string[], re: RegExp) => list.some((f) => re.test(f));

/** FLUX.2 Klein's three files, when they're all installed. */
function kleinFiles(inv: Inventory): FluxComponents | null {
  const unet = inv.unets.find((f) => /klein/i.test(f) && /4b/i.test(f)); // the 9B one has another text encoder
  const text = inv.clips.find((f) => /qwen[_-]?3[_-]?4b/i.test(f));
  const vae = inv.vaes.find(isFlux2);
  return unet && text && vae ? { unet, clipT5: text, clipL: "", vae } : null;
}

/** Which image model families are fully installed, and exactly what's missing for the rest. */
export function modelReadiness(inv: Inventory): FamilyCheck[] {
  const sdxl: FamilyCheck["missing"] = has(inv.checkpoints, /./) ? [] : [{ file: "sd_xl_base_1.0.safetensors (or any SDXL checkpoint)", folder: "checkpoints" }];
  // Either Flux will do: a complete FLUX.2 Klein renders without FLUX.1's files.
  const klein = !!kleinFiles(inv);
  const flux: FamilyCheck["missing"] = klein ? [] : [
    ...(inv.unets.some(isFlux1) ? [] : [{ file: "flux1-dev.safetensors (or flux1-schnell)", folder: "diffusion_models" }]),
    ...(has(inv.clips, /t5/i) ? [] : [{ file: "t5xxl_fp8_e4m3fn.safetensors", folder: "text_encoders" }]),
    ...(has(inv.clips, /clip_l/i) ? [] : [{ file: "clip_l.safetensors", folder: "text_encoders" }]),
    ...(inv.vaes.some((f) => /^ae\.|flux/i.test(f) && !isFlux2(f)) ? [] : [{ file: "ae.safetensors", folder: "vae" }]),
  ];
  const z: FamilyCheck["missing"] = [
    ...(has(inv.unets, /z[_-]?image/i) ? [] : [{ file: "z_image_turbo_bf16.safetensors", folder: "diffusion_models" }]),
    ...(has(inv.clips, /qwen[_-]?3[_-]?4b/i) ? [] : [{ file: "qwen_3_4b.safetensors", folder: "text_encoders" }]),
    ...(has(inv.vaes, /^ae\./i) ? [] : [{ file: "ae.safetensors", folder: "vae" }]),
  ];
  return [
    { id: "sdxl", label: "SDXL / SD", ready: !sdxl.length, missing: sdxl, supported: true },
    { id: "flux", label: "Flux", ready: !flux.length, missing: flux, supported: true },
    { id: "zimage", label: "Z-Image Turbo", ready: !z.length, missing: z, supported: true },
  ];
}


// ── Picking the best engine for the hardware ────────────────────────────────

/** One way to render with what's installed, with settings tuned for it. */
export type EngineChoice = {
  id: string;
  arch: Arch;
  label: string;
  /** Why it's ranked here, in plain words. */
  note: string;
  /** Rough speed on this hardware. */
  speed: "fast" | "medium" | "slow";
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  checkpoint?: string;
  flux?: FluxComponents;
  zimage?: { unet: string; clip: string; vae: string };
  weightDtype?: "default" | "fp8_e4m3fn";
};

export type HardwareState = {
  /** RTX 5080 docked and verified (beast mode). */
  beast: boolean;
  /** VRAM of the GPU ComfyUI uses, if known. */
  vramGb: number | null;
};

const find = (list: string[], ...res: RegExp[]) => {
  for (const re of res) {
    const hit = list.find((f) => re.test(f));
    if (hit) return hit;
  }
  return undefined;
};
const isFp8 = (f: string) => /fp8|e4m3|e5m2|q8|gguf/i.test(f);

/**
 * Rank every engine the installed files allow, best first, for this hardware.
 * Beast mode (16 GB+ VRAM): Z-Image Turbo (best quality for the speed) → Flux (8-bit so it
 * fits) → SDXL. Without the GPU: the lightest, fewest-step models first.
 */
export function planEngines(inv: Inventory, hw: HardwareState): EngineChoice[] {
  const big = hw.beast || (hw.vramGb ?? 0) >= 15;
  const out: EngineChoice[] = [];

  // Z-Image Turbo
  const zUnet = find(inv.unets, /z[_-]?image/i);
  const zClip = find(inv.clips, /qwen[_-]?3[_-]?4b/i);
  const zVae = find(inv.vaes.filter((f) => !isFlux2(f)), /^ae\./i, /flux|ae/i);
  if (zUnet && zClip && zVae)
    out.push({
      id: "zimage",
      arch: "zimage",
      label: "Z-Image Turbo",
      note: big ? "Best quality for the speed on 16 GB." : "Good quality, but slow without the GPU.",
      speed: big ? "fast" : "slow",
      steps: 8,
      cfg: 1,
      sampler: "res_multistep",
      scheduler: "simple",
      zimage: { unet: zUnet, clip: zClip, vae: zVae },
      weightDtype: big ? "default" : "fp8_e4m3fn",
    });

  // FLUX.2 Klein 4B: there whenever Print 3D's photo editor is.
  const klein = kleinFiles(inv);
  if (klein)
    out.push({
      id: "flux2",
      arch: "flux",
      label: "Flux.2 Klein",
      note: big ? "Newest Flux: sharp pictures in 4 steps." : "Newest Flux, but slow without the GPU.",
      speed: big ? "fast" : "slow",
      steps: 4,
      cfg: 1,
      sampler: "euler",
      scheduler: "simple",
      flux: klein,
      weightDtype: big ? "default" : "fp8_e4m3fn",
    });

  // FLUX.1 (separate UNET + T5 + CLIP-L + VAE). Prefer 8-bit files; load full ones in 8-bit.
  const fluxUnets = inv.unets.filter(isFlux1);
  const fUnet = find(fluxUnets.filter(isFp8), /dev/i, /./) ?? find(fluxUnets, /dev/i, /schnell/i, /./);
  const t5 = find(inv.clips.filter(isFp8), /t5/i) ?? find(inv.clips, /t5/i);
  const clipL = find(inv.clips, /clip[_-]?l/i);
  const fVae = find(inv.vaes.filter((f) => !isFlux2(f)), /^ae\./i, /flux/i);
  if (fUnet && t5 && clipL && fVae) {
    const schnell = /schnell/i.test(fUnet);
    const needs8bit = big ? !isFp8(fUnet) : true;
    out.push({
      id: "flux",
      arch: "flux",
      label: schnell ? "Flux schnell" : "Flux dev",
      note: needs8bit
        ? `Loaded in 8-bit so it fits ${big ? "16 GB" : "memory"} (full-size Flux overflows the card and stalls).`
        : "Highest detail and the best text in images.",
      speed: big ? (schnell ? "fast" : "medium") : "slow",
      steps: schnell ? 4 : 20,
      cfg: 3.5,
      sampler: "euler",
      scheduler: "simple",
      flux: { unet: fUnet, clipT5: t5, clipL, vae: fVae },
      weightDtype: needs8bit ? "fp8_e4m3fn" : "default",
    });
  }

  // SDXL / SD checkpoints (single file). Fast distilled ones first without a GPU.
  const ckpts = inv.checkpoints.filter((f) => !/flux|svd|video|wan|ltx/i.test(f));
  const turbo = find(ckpts, /turbo|lightning|hyper|lcm/i);
  const quality = find(ckpts, /juggernaut|realvis|dreamshaper.*xl|xl/i) ?? ckpts[0];
  const addCkpt = (ck: string, fast: boolean) =>
    out.push({
      id: `ckpt:${ck}`,
      arch: "sdxl",
      label: ck.replace(/\.(safetensors|ckpt)$/i, ""),
      note: fast ? "Distilled: a few steps, quickest option." : "Reliable all-rounder.",
      speed: fast ? "fast" : big ? "medium" : "slow",
      steps: fast ? 6 : big ? 30 : 20,
      cfg: fast ? 1.5 : 6.5,
      sampler: fast ? "euler_ancestral" : "dpmpp_2m",
      scheduler: fast ? "normal" : "karras",
      checkpoint: ck,
    });
  if (big) {
    if (quality) addCkpt(quality, false);
    if (turbo && turbo !== quality) addCkpt(turbo, true);
  } else {
    if (turbo) addCkpt(turbo, true);
    if (quality && quality !== turbo) addCkpt(quality, false);
  }

  // Without the GPU, the lightest models go first.
  if (!big) {
    const rank = (e: EngineChoice) => (e.speed === "fast" ? 0 : e.arch === "sdxl" ? 1 : e.arch === "zimage" ? 2 : 3);
    out.sort((a, b) => rank(a) - rank(b));
  }
  return out;
}

/** The best image models for an RTX 5080 (16 GB), with what each is for. */
export const RTX5080_PICKS = [
  {
    name: "Z-Image Turbo",
    files: "z_image_turbo_bf16 + qwen_3_4b + ae",
    why: "Best quality for the speed: photoreal, follows prompts well, 8 steps. Fits 16 GB comfortably.",
  },
  {
    name: "Flux.1 dev, 8-bit",
    files: "flux1-dev (loaded in 8-bit) + t5xxl_fp8_e4m3fn + clip_l + ae",
    why: "Most detail and the best text inside images. Use the 8-bit T5, not the 10 GB fp16 one.",
  },
  {
    name: "Flux.1 schnell, 8-bit",
    files: "flux1-schnell + the same encoders",
    why: "Flux look in 4 steps, for fast drafts.",
  },
  {
    name: "SDXL (Juggernaut XL or RealVisXL)",
    files: "one checkpoint file",
    why: "Lightest and quickest; huge choice of styles and LoRAs.",
  },
] as const;
