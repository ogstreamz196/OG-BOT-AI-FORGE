/**
 * Send a 3D print to the owner's docked Pocket through the Forge's private inbox (kit 1.9.51, og_inbox.py). It builds the
 * same plan as the studio's Print 3D card (object-look.ts, print3d.ts). Not part of the drive kit.
 *
 *   bun scripts/forge-send.ts spec.json > job.sql     then run job.sql on the Forge's database (docs/sql/2026-12-25-forge-inbox.sql)
 *
 * spec.json: { "title": "Smart car", "height_mm": 64, "printer": "h3c", "tries": 2,
 *              "photos": [{ "id": "front", "png": "car.png" }],
 *              "look": { "name", "kind", "sure", "clues", "angles", "noses", "same_sides", "width_mm", "length_mm", "height_mm", "colours", "details" } }
 * height_mm is the standing height, not the longest side. Photos are PNG with bars and strangers already cut away.
 * `look` (what the vision model answers in the studio) is optional: with it, the sides nobody photographed are drawn first.
 * `doll: true` makes one person into a PrintCess doll (doll-look.ts). It needs the photo editor: without it the plain figurine is made.
 * Always send `who` with it: "deep brown skin, black curly hair, red coat, ...".
 *
 * Pictures only (kit 1.9.53), with the photo editor: { "title": "...", "photos": [{ "id": "front", "png": "car.png" }],
 *   "draw": [{ "name": "one", "from": "front", "text": "what to change" }] }. `from` is a photo or an earlier picture's name (letters only).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { dollPlan } from "../src/lib/doll-look";
import { drawnPlan, isCar, sizesFor, type ObjectLook } from "../src/lib/object-look";
import { editWorkflow, queueBody, queuePhotoName, VIEWS, type PrinterId, type ViewId } from "../src/lib/print3d";

export type SendSpec = { title: string; height_mm: number; printer: string; tries?: number; photos: { id: ViewId; png: string }[]; look?: ObjectLook; doll?: boolean; who?: string };

export type PictureSpec = { title: string; photos: { id: ViewId; png: string }[]; draw: { name: string; from: string; text: string }[] };

/** A job that only makes pictures. Pure + tested. */
export function buildPictures(spec: PictureSpec, stamp: string, seed = () => Math.floor(Math.random() * 2 ** 31)) {
  return {
    photos: spec.photos.map((p) => ({ name: queuePhotoName(stamp, p.id), png: p.png })),
    draw: spec.draw.map((d) => ({ file: queuePhotoName(stamp, d.name as ViewId), label: d.name, graph: editWorkflow(queuePhotoName(stamp, d.from as ViewId), null, d.text, seed()) })),
  };
}

/** `png` is base64 here. `make` works from the photos alone; `drawn` has the unseen sides drawn first, for a computer with the photo editor's models. Pure + tested. */
export function buildPrint(spec: SendSpec, stamp: string, seed = () => Math.floor(Math.random() * 2 ** 31)) {
  const label = (id: ViewId) => VIEWS.find((v) => v.id === id)!.label;
  const tries = Math.min(5, Math.max(1, spec.tries ?? 2));
  const look = spec.look ?? null, printer = spec.printer as PrinterId;
  const plain = queueBody({ title: spec.title, stamp, photos: spec.photos.map((p) => ({ ...p, label: label(p.id) })), tries, height_mm: spec.height_mm, printer, real: sizesFor(look), car: isCar(look), seed });
  if (spec.doll) return { ...plain, drawn: dollPlan({ photo: spec.photos[0]!.id, stamp, tries, height_mm: spec.height_mm, printer, seed, who: spec.who ?? "" }) };
  const drawn = drawnPlan({ look, used: spec.photos.map((p) => p.id), stamp, tries, height_mm: spec.height_mm, printer, seed });
  return drawn ? { ...plain, drawn } : plain;
}

if (import.meta.main) {
  const path = process.argv[2] ?? "";
  const spec = JSON.parse(readFileSync(path, "utf8")) as SendSpec;
  const photos = spec.photos.map((p) => {
    const data = readFileSync(resolve(dirname(path), p.png));
    if (!data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) throw new Error(`${p.png} isn't a PNG`);
    return { id: p.id, png: data.toString("base64") };
  });
  const id = `${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}-${crypto.randomUUID().slice(0, 6)}`;
  const stamp = Date.now().toString(36);
  const pictures = "draw" in spec;
  const body = pictures ? buildPictures({ ...(spec as unknown as PictureSpec), photos }, stamp) : buildPrint({ ...spec, photos }, stamp);
  const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
  console.log(`insert into public.forge_inbox (id, kind, title, body) values (${q(id)}, '${pictures ? "picture" : "print"}', ${q(spec.title)}, ${q(JSON.stringify(body))}::jsonb) returning id, state;`);
}
