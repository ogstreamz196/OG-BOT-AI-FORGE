/**
 * Build a Forge video job for the Intel's job inbox (kit 1.9.50), with the studio's own clip graphs (media-gen.ts), so
 * a cloud Claude makes exactly what the Video studio would. Not part of the drive kit: it runs where the job is written.
 *
 *   bun scripts/forge-video-job.ts spec.json out-folder
 *
 * spec.json: { "name": "car-challenge", "title": "OGSTREAMZ model: Forge challenge", "engine": "wan22" | "ltx23",
 *              "shape": "wide" | "tall" | "square", "sharp": true, "seconds": 5,
 *              "scenes": [{ "picture": "path/to/still.png", "prompt": "...", "negative": "..." }] }
 * Pictures must be PNG (convert first). The out-folder gets job.json and the pictures renamed og-video-<id>-<n>.png.
 * Then: commit the folder to the `forge-inbox` branch as inbox/<name>/ and open an issue labelled `forge-video` with the
 * line `Job: inbox/<name>/job.json` (AGENTS.md, "Video job inbox").
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { filmBody, type ClipEngine, type ShapeId } from "../src/lib/media-gen";

type Spec = {
  name: string; title: string; engine: ClipEngine; shape: ShapeId; sharp?: boolean; seconds?: number; seed?: number;
  scenes: { picture: string; prompt: string; negative?: string }[];
};

export function buildJob(spec: Spec, tag: string) {
  if (!/^[a-z0-9][a-z0-9-]{2,60}$/.test(spec.name)) throw new Error("name: 3-61 lowercase letters, digits and dashes");
  if (spec.engine !== "wan22" && spec.engine !== "ltx23") throw new Error("engine must be wan22 or ltx23");
  if (!spec.scenes?.length || spec.scenes.length > 12) throw new Error("1 to 12 scenes");
  const seconds = Math.min(30, Math.max(1, spec.seconds ?? 5));
  const seed = (spec.seed ?? Date.now()) % 2 ** 32;
  const pictures = spec.scenes.map((_, i) => `og-video-${tag}-${i + 1}.png`);
  const scenes = spec.scenes.map((s, i) => {
    const one = filmBody({
      id: `${tag}-${i + 1}`, title: spec.title, chat: "", engine: spec.engine, shape: spec.shape ?? "wide", sharp: spec.sharp ?? true,
      cut: seconds, shots: [{ prompt: s.prompt, ...(s.negative ? { negative: s.negative } : {}) }], seed: (seed + i * 7919) % 2 ** 32,
      photo: pictures[i] ?? null,
    });
    const first = one.scenes[0];
    if (!first) throw new Error("no clip was built");
    return { id: i + 1, clip: first.clip };
  });
  const pace = filmBody({ id: tag, title: spec.title, chat: "", engine: spec.engine, shape: spec.shape ?? "wide", sharp: spec.sharp ?? true, cut: seconds, shots: [{ prompt: "x" }], seed }).pace;
  return { title: spec.title.slice(0, 120), pictures, film: { cut: seconds, pace, scenes } };
}

if (import.meta.main) {
  const [specPath = "", out = ""] = process.argv.slice(2);
  if (!specPath || !out) throw new Error("usage: bun scripts/forge-video-job.ts spec.json out-folder");
  const spec = JSON.parse(readFileSync(specPath, "utf8")) as Spec;
  const tag = Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, "x").padEnd(6, "x");
  const job = buildJob(spec, tag);
  mkdirSync(out, { recursive: true });
  spec.scenes.forEach((s, i) => {
    const src = resolve(dirname(specPath), s.picture);
    if (!readFileSync(src).subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) throw new Error(`${s.picture} isn't a PNG`);
    copyFileSync(src, join(out, job.pictures[i] ?? ""));
  });
  writeFileSync(join(out, "job.json"), JSON.stringify(job, null, 1));
  console.log(`inbox/${spec.name}/job.json: ${job.film.scenes.length} scene(s), ${spec.engine}, ${job.film.cut} s each`);
}
