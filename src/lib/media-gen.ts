/**
 * Full songs and videos on the owner's own card (the owner, 2026-12-24: "I want full songs like suno and ability to make
 * video like muvio", "most efficient for 1.5min videos with option for longer"). Pure graph builders and thin clients.
 *
 *   song   ACE Music V1 Flash: vocals and band in one go, up to 10 minutes
 *   wan22  Wan 2.2 14B, 4 steps: 5-second clips from a picture (Z-Image Turbo paints it when there isn't one)
 *   ltx23  LTX-2.3: clips with their own sound, or performed to the song. Heavy, so it's a button, not automatic
 *
 * Every video goes to the Pocket 4 as a "film" (scripts/og_media.py): it makes each clip and joins them by itself, so the
 * phone that asked can close.
 */
import { txt2imgWorkflow } from "./image-gen";
import { driveLink, peerFetch, type Peer } from "./drive-link";
import { streamOllama, storyboardPrompt, parseStoryboard, type StoryScene } from "./mv-pipeline";

export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
export type OutFile = { filename: string; subfolder: string; type: string };
export type ClipEngine = "wan22" | "ltx23";

export const SONG_MODEL = "ace_music_v1_flash_int8_convrot.safetensors";
export const WAN = {
  high: "wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors",
  low: "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors",
  highLora: "wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors",
  lowLora: "wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors",
  text: "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
  vae: "wan_2.1_vae.safetensors",
};
export const LTX = {
  model: "ltx-2.3-22b-dev-fp8.safetensors",
  lora: "ltx_2.3_22b_distilled_1.1_lora_dynamic_fro09_avg_rank_111_bf16.safetensors",
  text: "gemma_3_12B_it_fp4_mixed.safetensors",
  upscaler: "ltx-2.3-spatial-upscaler-x2-1.1.safetensors",
};

// ── lengths ─────────────────────────────────────────────────────────────────────
/** 1 min 30 s is what everything is tuned for: one song, 18 clips of 5 seconds. */
export const DEFAULT_SECONDS = 90;
export const SONG_LENGTHS = [30, 60, 90, 120, 180, 240, 360, 600];
export const VIDEO_LENGTHS = [5, 10, 30, 60, 90, 120, 180, 300];
export const CLIP_SECONDS = 5;
export const MAX_CLIPS = 120;

export function clock(sec: number): string {
  const s = Math.round(sec);
  if (s < 60) return `${s} sec`;
  return s % 60 ? `${Math.floor(s / 60)} min ${s % 60} sec` : `${s / 60} min`;
}

/** A length said in words ("a 90 second song", "2 min video", "one and a half minutes"), or null. Pure + tested. */
export function secondsIn(text: string): number | null {
  const t = text.toLowerCase().replace(/\bone and a half\b/, "1.5").replace(/\ba (?=minute)/, "1 ").replace(/\bhalf a minute\b/, "30 seconds");
  const m = /(\d+(?:\.\d+)?)[\s-]*(minutes?|mins?|m\b|seconds?|secs?|s\b)/.exec(t);
  if (!m) return null;
  const s = Number(m[1]) * (m[2]!.startsWith("m") ? 60 : 1);
  return s >= 3 && s <= 600 ? Math.round(s) : null;
}

/** The closest length on offer. */
export const nearest = (list: number[], s: number) => list.reduce((a, b) => (Math.abs(b - s) < Math.abs(a - s) ? b : a));

/**
 * How many clips to make. `reuse` shows every clip twice (half the work); the film goes round them again to fill the
 * length. Pure + tested.
 */
export function clipCount(seconds: number, cut: number, reuse = false): number {
  const all = Math.ceil(seconds / Math.max(1, cut) - 0.05);
  return Math.max(1, Math.min(MAX_CLIPS, reuse && all > 3 ? Math.ceil(all / 2) : all));
}

// ── songs ───────────────────────────────────────────────────────────────────────
const LIMIT = 4096; // the model's own limit for each box

export function songGraph(o: { style: string; lyrics: string; seconds: number; seed: number; prefix?: string }): Graph {
  const words = { caption: o.style.slice(0, LIMIT), lyrics: o.lyrics.slice(0, LIMIT), duration: Math.max(10, Math.min(600, o.seconds)), seed: o.seed };
  return {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: SONG_MODEL } },
    "6": { class_type: "AceMusicFlashGenerateABC", inputs: { clip: ["1", 1], ...words, max_abc_tokens: 8192, plan_mode: "generate" } },
    "7": {
      class_type: "TextEncodeAceMusicFlash",
      inputs: { clip: ["1", 1], ...words, use_abc: false, plan_mode: "use supplied plan", "plan_mode.plan": ["6", 1], abc: ["6", 0] },
    },
    "8": { class_type: "EmptyAceMusicFlashLatentAudio", inputs: { seconds: ["7", 1], batch_size: 1 } },
    "9": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["7", 0] } },
    "10": {
      class_type: "KSampler",
      inputs: { model: ["1", 0], seed: o.seed, steps: 15, cfg: 1, sampler_name: "ab3", scheduler: "simple", denoise: 1, positive: ["7", 0], negative: ["9", 0], latent_image: ["8", 0] },
    },
    "11": { class_type: "VAEDecodeAudio", inputs: { samples: ["10", 0], vae: ["1", 2] } },
    "13": { class_type: "SaveAudioMP3", inputs: { audio: ["11", 0], filename_prefix: o.prefix ?? "audio/og_song", quality: "V0" } },
  };
}

export type SongAsk = { idea: string; style: string; language: string; seconds: number };

/** Ask the local writing model for a whole song: title, a description of the sound, and tagged lyrics. Pure + tested. */
export function songPrompt(o: SongAsk): string {
  const parts = o.seconds <= 45 ? "one verse and one chorus" : o.seconds <= 75 ? "a verse, a chorus and a short second verse" : o.seconds <= 150 ? "two verses, a chorus sung twice and a short bridge" : "an intro, two or three verses, a chorus that comes back each time, a bridge and an outro";
  return `Write a complete song.
Idea: ${o.idea}
Style: ${o.style}
Lyrics language: ${o.language}
Length: about ${clock(o.seconds)} when sung, so write ${parts}: about ${Math.round(o.seconds * 1.6)} words in total.

Answer in EXACTLY this format, nothing else:
TITLE: <song title>
STYLE: <two sentences: genre, mood, BPM, musical key, the lead singer's voice, the main instruments, the mix. No artist names.>
LYRICS:
<the lyrics. Every section starts with its tag alone on a line: [Verse], [Chorus], [Bridge] or [Outro]. Short singable lines with a strong, repeated chorus. No chords, no notes, no stage directions.>`;
}

/** The sound description the song model reads. */
export function songStyle(o: { style: string; written?: string; language: string; instrumental: boolean }): string {
  const base = (o.written?.trim() || o.style.trim()).replace(/\s+/g, " ").replace(/[.\s]+$/, "");
  return o.instrumental ? `${base}. Instrumental, no vocals.` : /vocal|voice|sing|rap/i.test(base) && base.includes(o.language) ? `${base}.` : `${base}. ${o.language} vocals.`;
}

// ── clips ───────────────────────────────────────────────────────────────────────
export const SHAPES = [
  { id: "wide", label: "Wide", hint: "16:9, YouTube and TV", fast: [832, 480], sharp: [1280, 720] },
  { id: "tall", label: "Tall", hint: "9:16, TikTok and Reels", fast: [480, 832], sharp: [720, 1280] },
  { id: "square", label: "Square", hint: "1:1, posts", fast: [640, 640], sharp: [960, 960] },
] as const;
export type ShapeId = (typeof SHAPES)[number]["id"];

export function sizeFor(shape: ShapeId, sharp: boolean, engine: ClipEngine): [number, number] {
  const s = SHAPES.find((x) => x.id === shape) ?? SHAPES[0];
  const [w, h] = sharp ? s.sharp : s.fast;
  // LTX-2.3 draws at half size first, so both sides are multiples of 64.
  return engine === "ltx23" ? [Math.round(w / 64) * 64, Math.round(h / 64) * 64] : [w, h];
}

/** Wan wants 4n+1 pictures at 16 a second; LTX 8n+1 at 24. One spare step, so a cut never runs out. Pure + tested. */
export function clipFrames(engine: ClipEngine, seconds: number): { fps: number; frames: number } {
  return engine === "wan22" ? { fps: 16, frames: Math.ceil((seconds * 16) / 4) * 4 + 1 } : { fps: 24, frames: Math.ceil((seconds * 24) / 8) * 8 + 1 };
}

const NEGATIVE = "blurry, low quality, distorted, deformed, extra limbs, bad hands, static, frozen, subtitles, text, watermark, logo";

export type Clip = {
  prompt: string;
  negative?: string;
  width: number;
  height: number;
  seconds: number;
  seed: number;
  prefix: string;
  /** The picture it starts from: a ComfyUI input name, or "{{picture}}" for the one the Pocket makes or carries over. */
  image?: string;
  /** LTX-2.3 only: perform to this part of the song. */
  song?: { file: OutFile; start: number };
};

const saveVideo = (images: [string, number], fps: number, prefix: string, audio?: [string, number]): Graph => ({
  "90": { class_type: "CreateVideo", inputs: { images, fps, ...(audio ? { audio } : {}) } },
  "91": { class_type: "SaveVideo", inputs: { video: ["90", 0], filename_prefix: prefix, format: "auto", "format.codec": "auto" } },
});
const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });

/** Wan 2.2 14B image to video with the 4-step LoRAs, as in ComfyUI's official template. */
function wanGraph(c: Clip): Graph {
  const { fps, frames } = clipFrames("wan22", c.seconds);
  const sampler = (model: string, latent: [string, number], start: number, end: number, first: boolean) =>
    node("KSamplerAdvanced", {
      model: [model, 0], positive: ["12", 0], negative: ["12", 1], latent_image: latent,
      add_noise: first ? "enable" : "disable", noise_seed: first ? c.seed : 0, steps: 4, cfg: 1, sampler_name: "euler", scheduler: "simple",
      start_at_step: start, end_at_step: end, return_with_leftover_noise: first ? "enable" : "disable",
    });
  return {
    "1": node("UNETLoader", { unet_name: WAN.high, weight_dtype: "default" }),
    "2": node("UNETLoader", { unet_name: WAN.low, weight_dtype: "default" }),
    "3": node("LoraLoaderModelOnly", { model: ["1", 0], lora_name: WAN.highLora, strength_model: 1 }),
    "4": node("LoraLoaderModelOnly", { model: ["2", 0], lora_name: WAN.lowLora, strength_model: 1 }),
    "5": node("ModelSamplingSD3", { model: ["3", 0], shift: 5 }),
    "6": node("ModelSamplingSD3", { model: ["4", 0], shift: 5 }),
    "7": node("CLIPLoader", { clip_name: WAN.text, type: "wan", device: "default" }),
    "8": node("VAELoader", { vae_name: WAN.vae }),
    "9": node("CLIPTextEncode", { text: c.prompt, clip: ["7", 0] }),
    "10": node("CLIPTextEncode", { text: c.negative || NEGATIVE, clip: ["7", 0] }),
    "11": node("LoadImage", { image: c.image ?? "{{picture}}" }),
    "12": node("WanImageToVideo", { positive: ["9", 0], negative: ["10", 0], vae: ["8", 0], width: c.width, height: c.height, length: frames, batch_size: 1, start_image: ["11", 0] }),
    "13": sampler("5", ["12", 2], 0, 2, true),
    "14": sampler("6", ["13", 0], 2, 4, false),
    "15": node("VAEDecode", { samples: ["14", 0], vae: ["8", 0] }),
    ...saveVideo(["15", 0], fps, c.prefix),
  };
}

/** LTX-2.3 with the distilled LoRA in two stages (half size, then twice the size), as in ComfyUI's official templates. */
function ltxGraph(c: Clip): Graph {
  const { fps, frames } = clipFrames("ltx23", c.seconds);
  const stage = (model: string, latent: string, sigmas: string, seed: number, at: number, positive: [string, number], negative: [string, number]): Graph => ({
    [at]: node("RandomNoise", { noise_seed: seed }),
    [at + 1]: node("CFGGuider", { model: [model, 0], positive, negative, cfg: 1 }),
    [at + 2]: node("KSamplerSelect", { sampler_name: "euler" }),
    [at + 3]: node("ManualSigmas", { sigmas }),
    [at + 4]: node("SamplerCustomAdvanced", { noise: [`${at}`, 0], guider: [`${at + 1}`, 0], sampler: [`${at + 2}`, 0], sigmas: [`${at + 3}`, 0], latent_image: [latent, 0] }),
    [at + 5]: node("LTXVSeparateAVLatent", { av_latent: [`${at + 4}`, 0] }),
  });
  const pic = Boolean(c.image);
  return {
    "1": node("CheckpointLoaderSimple", { ckpt_name: LTX.model }),
    "2": node("LoraLoaderModelOnly", { model: ["1", 0], lora_name: LTX.lora, strength_model: 0.5 }),
    "3": node("LTXAVTextEncoderLoader", { text_encoder: LTX.text, ckpt_name: LTX.model, device: "default" }),
    "4": node("CLIPTextEncode", { text: c.prompt, clip: ["3", 0] }),
    "5": node("ConditioningZeroOut", { conditioning: ["4", 0] }),
    "6": node("LTXVConditioning", { positive: ["4", 0], negative: ["5", 0], frame_rate: fps }),
    "7": node("LTXVAudioVAELoader", { ckpt_name: LTX.model }),
    "8": node("EmptyLTXVLatentVideo", { width: c.width / 2, height: c.height / 2, length: frames, batch_size: 1 }),
    ...(c.song
      ? {
          "10": node("LoadAudio", { audio: `${c.song.file.subfolder ? `${c.song.file.subfolder}/` : ""}${c.song.file.filename} [${c.song.file.type || "output"}]` }),
          "11": node("TrimAudioDuration", { audio: ["10", 0], start_index: c.song.start, duration: frames / fps }),
          "12": node("LTXVAudioVAEEncode", { audio: ["11", 0], audio_vae: ["7", 0] }),
          "13": node("SolidMask", { value: 0, width: c.width, height: c.height }),
          "14": node("SetLatentNoiseMask", { samples: ["12", 0], mask: ["13", 0] }),
        }
      : { "14": node("LTXVEmptyLatentAudio", { audio_vae: ["7", 0], frames_number: frames, frame_rate: fps, batch_size: 1 }) }),
    ...(pic
      ? {
          "20": node("LoadImage", { image: c.image }),
          "21": node("ImageScale", { image: ["20", 0], upscale_method: "lanczos", width: c.width, height: c.height, crop: "center" }),
          "22": node("LTXVPreprocess", { image: ["21", 0], img_compression: 18 }),
          "23": node("LTXVImgToVideoInplace", { vae: ["1", 2], image: ["22", 0], latent: ["8", 0], strength: 0.7, bypass: false }),
        }
      : {}),
    "24": node("LTXVConcatAVLatent", { video_latent: [pic ? "23" : "8", 0], audio_latent: ["14", 0] }),
    ...stage("2", "24", "1.0, 0.99375, 0.9875, 0.98125, 0.975, 0.909375, 0.725, 0.421875, 0.0", c.seed, 30, ["6", 0], ["6", 1]),
    "40": node("LTXVCropGuides", { positive: ["6", 0], negative: ["6", 1], latent: ["35", 0] }),
    "41": node("LatentUpscaleModelLoader", { model_name: LTX.upscaler }),
    "42": node("LTXVLatentUpsampler", { samples: ["35", 0], upscale_model: ["41", 0], vae: ["1", 2] }),
    ...(pic ? { "43": node("LTXVImgToVideoInplace", { vae: ["1", 2], image: ["22", 0], latent: ["42", 0], strength: 1, bypass: false }) } : {}),
    "44": node("LTXVConcatAVLatent", { video_latent: [pic ? "43" : "42", 0], audio_latent: ["35", 1] }),
    ...stage("2", "44", "0.85, 0.7250, 0.4219, 0.0", 42, 50, ["40", 0], ["40", 1]),
    "60": node("VAEDecodeTiled", { samples: ["55", 0], vae: ["1", 2], tile_size: 768, overlap: 64, temporal_size: 4096, temporal_overlap: 4 }),
    "61": node("LTXVAudioVAEDecode", { samples: ["55", 1], audio_vae: ["7", 0] }),
    ...saveVideo(["60", 0], fps, c.prefix, ["61", 0]),
  };
}

export const clipGraph = (engine: ClipEngine, c: Clip): Graph => (engine === "wan22" ? wanGraph(c) : ltxGraph(c));

/** The still a clip starts from, by Z-Image Turbo. */
export function pictureGraph(prompt: string, width: number, height: number, seed: number): Graph {
  const g = txt2imgWorkflow({
    prompt, styleId: "none", negative: "", checkpoint: "", width, height, steps: 8, cfg: 1, sampler: "res_multistep", scheduler: "simple", seed, batch: 1, arch: "zimage",
  }) as Graph;
  for (const n of Object.values(g)) if (n.class_type === "SaveImage") n.inputs["filename_prefix"] = "og_film/picture";
  return g;
}

// ── films ───────────────────────────────────────────────────────────────────────
export type Shot = { prompt: string; negative?: string };
export type FilmScene = { id: number; picture?: Graph; clip: Graph; follow?: boolean };
export type FilmBody = { id: string; title: string; chat: string; cut: number; song: OutFile | null; pace: string; scenes: FilmScene[] };

/** What makes two films' clips take the same time. */
export const paceKey = (engine: ClipEngine, w: number, h: number, cut: number) => `${engine}-${w}x${h}-${cut}`;

/**
 * The whole film as the Pocket's recipe. `oneShot`: one continuous shot, each part starting from the last picture of the
 * part before. `photo`: the first (or only) shot starts from this uploaded picture. Pure + tested.
 */
export function filmBody(o: {
  id: string; title: string; chat: string; engine: ClipEngine; shape: ShapeId; sharp: boolean; cut: number; shots: Shot[]; seed: number;
  oneShot?: boolean; photo?: string | null; song?: OutFile | null; perform?: boolean;
}): FilmBody {
  const [width, height] = sizeFor(o.shape, o.sharp, o.engine);
  const scenes = o.shots.map((s, i): FilmScene => {
    const seed = (o.seed + i * 7919) % 2 ** 32;
    const follow = Boolean(o.oneShot && i > 0);
    const photo = i === 0 && o.photo ? o.photo : null;
    const clip = clipGraph(o.engine, {
      prompt: s.prompt, ...(s.negative ? { negative: s.negative } : {}), width, height, seconds: o.cut, seed, prefix: `og_film/${o.id.slice(0, 8)}_${i + 1}`,
      image: photo ?? "{{picture}}",
      ...(o.perform && o.song && o.engine === "ltx23" ? { song: { file: o.song, start: i * o.cut } } : {}),
    });
    return { id: i + 1, clip, ...(follow ? { follow } : photo ? {} : { picture: pictureGraph(s.prompt, width, height, seed) }) };
  });
  return { id: o.id, title: o.title, chat: o.chat, cut: o.cut, song: o.song ?? null, pace: paceKey(o.engine, width, height, o.cut), scenes };
}

const MOVES = ["slow push in", "wide establishing shot", "low angle tracking shot", "close-up with shallow focus", "slow orbit around the subject", "handheld follow shot", "high overhead shot", "side-on gliding shot"];
/** Different shots of one idea without the writing model. */
export const plainShots = (idea: string, n: number): Shot[] => Array.from({ length: n }, (_, i) => ({ prompt: `${idea}. ${MOVES[i % MOVES.length]}, natural movement, cinematic light` }));

export const shotsFrom = (scenes: StoryScene[]): Shot[] => scenes.map((s) => ({ prompt: s.diffusion_prompt.replace(/\s*--ar \S+/g, ""), negative: s.negative_prompt }));

/** At most this many shots per answer: a longer list gets cut off or repeats itself on the local models. */
export const SHOTS_AT_ONCE = 12;

/**
 * The shot list from the local writing model, a dozen at a time. Missing ones are filled from the idea, so a film is never
 * short. `lyrics` for a music video.
 */
export async function writeShots(o: {
  baseUrl: string; model: string; idea: string; lyrics?: string; look?: string; n: number; cut: number; bpm?: number; signal: AbortSignal; onProgress?: (done: number) => void;
}): Promise<StoryScene[]> {
  const out: StoryScene[] = [];
  while (out.length < o.n) {
    const n = Math.min(SHOTS_AT_ONCE, o.n - out.length);
    const ask = storyboardPrompt({
      lyrics: o.lyrics || `(no lyrics; the film is about: ${o.idea})`, bpm: o.bpm ?? 100, durationSec: n * o.cut, cutSec: o.cut, ...(o.look ? { look: o.look } : {}),
    });
    const more = out.length
      ? `\nThis is part ${Math.round(out.length / SHOTS_AT_ONCE) + 1} of the same film. Carry on after these shots, without repeating them: ${out.slice(-6).map((s) => s.action_description || s.diffusion_prompt.slice(0, 80)).join(" / ")}`
      : "";
    const text = await streamOllama({
      baseUrl: o.baseUrl, model: o.model, json: true, temperature: 0.5, signal: o.signal, onToken: () => {}, messages: [{ role: "user", content: `Idea: ${o.idea}\n${ask}${more}` }],
    });
    const got = parseStoryboard(text, o.cut).slice(0, n);
    if (!got.length && !out.length) throw new Error("The shot list came back unreadable. Try again, or pick another writing model in Settings.");
    if (!got.length) break;
    out.push(...got);
    o.onProgress?.(out.length);
  }
  const extra = plainShots(o.idea, o.n).slice(out.length).map((s) => ({ diffusion_prompt: s.prompt, action_description: s.prompt }));
  return parseStoryboard(JSON.stringify([...out, ...extra]), o.cut);
}

// ── the computer that makes them ────────────────────────────────────────────────
export type PackId = "song" | "video" | "sound";
export type MediaStatus = {
  comfy: boolean; comfy_version: string; packs: Record<PackId, { ready: boolean; wanted: boolean; gb: number }>;
  note?: string; pack?: PackId; files_left?: number; done_mb?: number; total_mb?: number; pace?: Record<string, number>; error?: string;
};
export type FilmState = {
  id: string; state: "running" | "done" | "failed" | "stopped"; step: string; error: string; file: OutFile | null; notes: string[];
  scenes: { id: number; picture: OutFile | null; clip: OutFile | null; error: string }[];
};

/** The computer with the RTX 5080 docked, or null. */
export const makerOf = (peers: Peer[] | undefined): Peer | null => peers?.find((p) => p.status.tier === "ultra" && !p.status.forge_off) ?? null;

async function ask<T>(p: Peer, path: string, body?: unknown): Promise<T> {
  const r = await peerFetch(p, path, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { signal: AbortSignal.timeout(15_000) });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(r.status === 404 && path === "/og/media" ? "old-kit" : d.error || `The computer answered with error ${r.status}.`);
  return d;
}
export const mediaStatus = (p: Peer) => ask<MediaStatus>(p, "/og/media");
export const getPack = (p: Peer, get: PackId) => ask<MediaStatus>(p, "/og/media", { get });
export const startFilm = (p: Peer, body: FilmBody) => ask<{ id: string }>(p, "/og/media/film", body);
export const filmState = (p: Peer, id: string) => ask<FilmState>(p, `/og/media/film/${encodeURIComponent(id)}`);

/** ComfyUI on that computer. */
export const comfyOf = (p: Peer) => `${p.base}/comfy`;

/** What the song node needs from ComfyUI. False: its ComfyUI is too old for this model. */
export async function songNodeReady(p: Peer): Promise<boolean> {
  const r = await peerFetch(p, "/comfy/object_info/AceMusicFlashGenerateABC", { signal: AbortSignal.timeout(15_000) });
  return r.ok && Object.keys((await r.json()) as object).length > 0;
}

const NAMES: Record<PackId, string> = { song: "The song model", video: "The video models", sound: "The video-with-sound models" };
/** One line about a model that isn't ready yet; null when it is. Pure + tested. */
export function packNote(m: MediaStatus | null | "old-kit", pack: PackId): string | null {
  if (m === "old-kit") return "The Pocket 4 is updating its kit first (it checks every 30 minutes). Then the models download by themselves.";
  if (!m) return "Checking the models on the Pocket 4.";
  const p = m.packs[pack];
  if (p.ready) return null;
  if (!m.comfy) return "ComfyUI isn't on this computer.";
  if (!p.wanted) return `${NAMES[pack]} ${pack === "song" ? "isn't" : "aren't"} on the Pocket 4 yet (${Math.round(p.gb)} GB).`;
  const verb = pack === "song" ? "is" : "are";
  if (m.note === "downloading" && m.pack === pack)
    return `${NAMES[pack]} ${verb} downloading: ${(Number(m.done_mb ?? 0) / 1000).toFixed(1)} of ${(Number(m.total_mb ?? 0) / 1000).toFixed(1)} GB${(m.files_left ?? 1) > 1 ? ` of this file, ${m.files_left! - 1} more after it` : ""}.`;
  if (m.pack && m.pack !== pack) return `${NAMES[pack]} ${verb} next, after ${NAMES[m.pack].toLowerCase()}.`;
  return `${NAMES[pack]} ${verb} ${m.note?.startsWith("waiting") || m.note?.startsWith("not enough") || m.note?.startsWith("trying") ? `not in yet: ${m.note}` : "about to download"}.`;
}

/** How long a film will take, from the pace this card has shown. Null until it has made some. Pure + tested. */
export function filmTime(m: MediaStatus | null | "old-kit", key: string, clips: number): string | null {
  const each = m && m !== "old-kit" ? m.pace?.[key] : undefined;
  if (!each) return null;
  const min = Math.max(1, Math.round((each * clips) / 60));
  return min < 60 ? `about ${min} min` : `about ${Math.floor(min / 60)} h ${min % 60} min`;
}

// ── showing what was made ───────────────────────────────────────────────────────
export const isAudio = (name: string) => /\.(mp3|wav|flac|m4a|ogg|opus)$/i.test(name);
export const isVideo = (name: string) => /\.(mp4|webm|mov|mkv)$/i.test(name);
const files = new Map<string, Promise<Blob>>();

/**
 * A finished song or video, from whichever computer has it: the drive server reads the file itself, so it plays with the
 * RTX 5080 away. The last few stay in memory.
 */
export function loadMedia(f: OutFile): Promise<Blob> {
  const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: f.type || "output" }).toString();
  const had = files.get(q);
  if (had) return had;
  const go = (async () => {
    const peers = [...(driveLink.get().peers ?? [])].sort((a, b) => Number(b.id === "pocket") - Number(a.id === "pocket"));
    for (const p of peers) {
      for (const path of [`/og/media/file?${q}`, `/comfy/view?${q}`]) {
        const r = await peerFetch(p, path).catch(() => null);
        if (r?.ok) return new Blob([await r.arrayBuffer()], { type: isAudio(f.filename) ? "audio/mpeg" : isVideo(f.filename) ? "video/mp4" : "image/png" });
      }
    }
    throw new Error(peers.length ? "It isn't on a computer that's on right now." : "Turn on the Pocket 4 to play it.");
  })();
  files.set(q, go);
  go.catch(() => files.delete(q));
  if (files.size > 12) files.delete(files.keys().next().value!);
  return go;
}
