import { cutoutWorkflow, editWorkflow, queuePhotoName, shapeWorkflow, VIEWS, type MakeBody, type PrinterId, type ViewId } from "./print3d";

/**
 * Print 3D looks before it builds (the owner, 2026-12-24: "Use some ai to determine what the object is and also reason with
 * the image to figure and analyse it first"). A vision model on the RTX 5080 names the object, its real size and the angle of
 * each photo. The size keeps the model from being squashed; the angle says which straight-on sides must be drawn, because the
 * shape model only understands views exactly a quarter turn apart.
 */
export const VISION_MODEL = "qwen3-vl:8b-instruct";

export const ANGLES = ["front", "front three-quarter", "side", "rear three-quarter", "rear", "top", "other"] as const;
export type Angle = (typeof ANGLES)[number];
export type Nose = "left" | "right" | "camera" | "away";
export type ObjectLook = {
  name: string;
  kind: string;
  sure: "high" | "medium" | "low";
  clues: string;
  /** The angle of each photo, in the order sent. */
  angles: Angle[];
  /** Where its front points in each photo, so a side photo goes to the right side wherever it was added. */
  noses?: Nose[];
  /** False for a photo of something else: it's left out. */
  same?: boolean[];
  /** Where the object is in each photo, 0 to 1000: left, top, right, bottom. The photo is cropped to it, so a car parked next to it stays out. */
  boxes?: (number[] | null)[];
  /** What each photo adds that the others don't show. */
  adds?: string[];
  /** Left and right look the same (cars, faces, bottles): one drawn side does for both. */
  same_sides: boolean;
  width_mm: number;
  length_mm: number;
  height_mm: number;
  colours: { part: string; hex: string }[];
  details: string;
  /** Each answer the AI gave for the real size, [width, length, height]: the kit weighs them against the photos. Gone once the owner types a size. */
  sizes?: Size[] | undefined;
};
export type Size = [number, number, number];

const num = { type: "number" };
const text = (maxLength: number) => ({ type: "string", maxLength });
/** Sent as Ollama's `format`, so the answer is always this shape. */
export const lookSchema = (photos: number) => ({
  type: "object",
  properties: {
    clues: text(300),
    name: text(80),
    kind: text(30),
    sure: { type: "string", enum: ["high", "medium", "low"] },
    photos: {
      type: "array",
      minItems: photos,
      maxItems: photos,
      items: {
        type: "object",
        properties: { angle: { type: "string", enum: ANGLES }, front_points: { type: "string", enum: ["left", "right", "camera", "away"] }, shows: text(140), same_object: { type: "boolean" } },
        required: ["angle", "front_points", "shows", "same_object"],
      },
    },
    same_sides: { type: "boolean" },
    length_mm: num,
    width_mm: num,
    height_mm: num,
    colours: { type: "array", maxItems: 8, items: { type: "object", properties: { part: text(30), hex: { type: "string" } }, required: ["part", "hex"] } },
    details: text(300),
  },
  required: ["clues", "name", "kind", "sure", "photos", "same_sides", "length_mm", "width_mm", "height_mm", "colours", "details"],
});

export const LOOK_SYSTEM =
  "You are looking at photos of one real object, usually from different angles, that will be made into a scale model. Find that same object in every photo and ignore everything around it. Then put together what all the photos show to work out exactly what it is: read badges, plates, shapes and trim. Then use what you know about that exact make and model. Answer in JSON only.";

export function lookPrompt(sides: string[], hint: string): string {
  return [
    sides.length > 1 ? `The ${sides.length} photos were added as: ${sides.join(", ")}.` : "",
    hint.trim() ? `The owner says about it (believe this over the picture): "${hint.trim().slice(0, 300)}".` : "",
    "Fill in: clues (what you can see that identifies it), name (make, model, generation, trim), kind (car, figure, shoe, ...), sure,",
    "photos (one entry per photo, in order: angle, where a photo that shows two sides at once is three-quarter, not front; front_points, which way the object's front points in that picture; shows, the badges, parts and details visible in that photo; same_object, false only when it is clearly a different object from the first photo),",
    "same_sides (true when its left and right sides look the same), length_mm (front to back), width_mm (left to right), height_mm of the REAL object as made,",
    "colours (up to 8 main parts, with hex colours), details (what a modeller must not miss, in two short sentences).",
  ].filter(Boolean).join(" ");
}

const size = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/** The model's answer, checked. Null when it isn't usable. Pure + tested. */
export function parseLook(answer: string, photos: number): ObjectLook | null {
  let d: Record<string, unknown>;
  try {
    d = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const name = String(d["name"] ?? "").trim().slice(0, 80);
  if (!name) return null;
  const angles = Array.isArray(d["photos"]) ? (d["photos"] as Record<string, unknown>[]) : [];
  const colours = Array.isArray(d["colours"]) ? (d["colours"] as { part?: unknown; hex?: unknown }[]) : [];
  const each = <T,>(f: (p: Record<string, unknown>, i: number) => T): T[] => Array.from({ length: photos }, (_, i) => f(angles[i] ?? {}, i));
  return {
    name,
    kind: String(d["kind"] ?? "").trim().slice(0, 30) || "object",
    sure: d["sure"] === "high" || d["sure"] === "medium" ? d["sure"] : "low",
    clues: String(d["clues"] ?? "").trim().slice(0, 300),
    angles: each((p) => (ANGLES.includes(p["angle"] as Angle) ? (p["angle"] as Angle) : "other")),
    noses: each((p) => (["left", "right", "away"].includes(String(p["front_points"])) ? (p["front_points"] as Nose) : "camera")),
    same: each((p, i) => i === 0 || p["same_object"] !== false),
    adds: each((p) => String(p["shows"] ?? "").trim().slice(0, 160)),
    same_sides: d["same_sides"] === true,
    width_mm: size(d["width_mm"]),
    length_mm: size(d["length_mm"]),
    height_mm: size(d["height_mm"]),
    colours: colours.filter((c) => /^#[0-9a-f]{6}$/i.test(String(c?.hex))).slice(0, 8).map((c) => ({ part: String(c.part ?? "").slice(0, 30), hex: String(c.hex).toLowerCase() })),
    details: String(d["details"] ?? "").trim().slice(0, 400),
  };
}

/** [width, length, height] in mm for the maker, or null when the size isn't known. Pure + tested. */
export function realSize(l: Pick<ObjectLook, "width_mm" | "length_mm" | "height_mm"> | null): Size | null {
  if (!l) return null;
  const s: Size = [l.width_mm, l.length_mm, l.height_mm];
  return s.every((x) => x > 0) && Math.max(...s) / Math.min(...s) <= 40 ? s : null;
}

/** What the maker is told: the size the owner typed, or every answer the AI gave. Pure + tested. */
export function sizesFor(l: ObjectLook | null): Size | Size[] | null {
  return l?.sizes && l.sizes.length > 1 ? l.sizes : realSize(l);
}

/** Both answers together, for the screen: halfway between them. Pure + tested. */
export function withSizes(l: ObjectLook, recalled: Size[]): ObjectLook {
  const mid = (i: number) => recalled.map((r) => r[i]!).sort((a, b) => a - b)[recalled.length >> 1]!;
  const looked = realSize(l);
  if (!recalled.length) return l;
  const spec: Size = [mid(0), mid(1), mid(2)];
  if (!looked) return { ...l, width_mm: spec[0], length_mm: spec[1], height_mm: spec[2] };
  const [w, d, h] = looked.map((x, i) => Math.round(Math.sqrt(x * spec[i]!))) as Size;
  return { ...l, width_mm: w, length_mm: d, height_mm: h, sizes: [looked, spec] };
}

export type Seen = { front: boolean; rear: boolean; side: boolean };
/**
 * The angle from plain yes/no answers about one photo. Straight on only when exactly one face shows: measured on Smart photos, asking
 * "which angle?" about four at once called an angled front "rear". `first`: that answer, only used to break a tie. Pure + tested.
 */
export function angleFrom(v: Seen, first: Angle): Angle {
  if (v.front && v.rear) return first.startsWith("rear") ? "rear three-quarter" : "front three-quarter";
  if (v.front) return v.side ? "front three-quarter" : "front";
  if (v.rear) return v.side ? "rear three-quarter" : "rear";
  return v.side ? "side" : first === "top" ? "top" : "other";
}

/** Look at each photo by itself for its angle. */
async function lookAngles(chat: string, l: ObjectLook, images: string[], signal: AbortSignal | null, fetchFn: typeof fetch): Promise<ObjectLook> {
  const yes = { type: "boolean" };
  const angles = [...l.angles];
  const boxes: (number[] | null)[] = images.map(() => null);
  const noses = [...(l.noses ?? angles.map((): Nose => "camera"))];
  for (const [i, image] of images.entries()) {
    try {
      const r = await fetchFn(chat, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          model: VISION_MODEL,
          stream: false,
          format: {
            type: "object",
            properties: { front_visible: yes, rear_visible: yes, side_visible: yes, front_end_is: { type: "string", enum: ["at the left of the picture", "at the right of the picture", "in the middle"] }, bbox_2d: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4 } },
            required: ["front_visible", "rear_visible", "side_visible", "front_end_is", "bbox_2d"],
          },
          options: { temperature: 0, num_predict: 120 },
          messages: [{ role: "user", images: [image], content: "Main object in this photo. front_visible: can you see its front face (for a car: headlights and grille)? rear_visible: can you see its back face (for a car: tail lights and boot)? side_visible: can you see along its flank (for a car: doors and both wheels of one side)? front_end_is: where in the picture is its front end? bbox_2d: the box round the whole of that object, not anything next to it, as [x1, y1, x2, y2] from 0 to 1000. JSON only." }],
        }),
      });
      const d = JSON.parse(((await r.json()) as { message?: { content?: string } }).message?.content ?? "") as Record<string, unknown>;
      if (typeof d["front_visible"] !== "boolean") continue;
      const box = d["bbox_2d"];
      if (Array.isArray(box) && box.length === 4 && box.every((v) => typeof v === "number")) boxes[i] = box as number[];
      const at = String(d["front_end_is"]);
      noses[i] = at.includes("left") ? "left" : at.includes("right") ? "right" : "camera";
      angles[i] = angleFrom({ front: d["front_visible"], rear: d["rear_visible"] === true, side: d["side_visible"] === true }, angles[i]!);
    } catch (e) {
      if (signal?.aborted) throw e; // the first look's answer stays
    }
  }
  return { ...l, angles, noses, boxes };
}

/** Ask for the size again by name alone, three times: the picture misleads it for some things, its memory for others. */
async function recall(chat: string, l: ObjectLook, signal: AbortSignal | null, fetchFn: typeof fetch): Promise<Size[]> {
  const out: Size[] = [];
  for (const seed of [1, 2, 3]) {
    try {
      const r = await fetchFn(chat, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          model: VISION_MODEL,
          stream: false,
          format: { type: "object", properties: { length_mm: num, width_mm: num, height_mm: num }, required: ["length_mm", "width_mm", "height_mm"] },
          options: { temperature: 0.4, seed, num_predict: 80 },
          messages: [{ role: "user", content: `Real size of a ${l.name} (${l.kind}), from its published specifications, in millimetres: length (front to back), width (left to right, without mirrors), height. JSON only.` }],
        }),
      });
      const d = JSON.parse(((await r.json()) as { message?: { content?: string } }).message?.content ?? "") as ObjectLook;
      const s = realSize({ width_mm: size(d.width_mm), length_mm: size(d.length_mm), height_mm: size(d.height_mm) });
      if (s) out.push(s);
    } catch (e) {
      if (signal?.aborted) throw e; // one missing answer is fine
    }
  }
  return out;
}

/** The same call again every few seconds while a print or video has the card (423, kit 1.9.58). */
function inLine(fetchFn: typeof fetch, signal: AbortSignal | null, onWait?: () => void, everyMs = 5000): typeof fetch {
  return async (input, init) => {
    for (;;) {
      const r = await fetchFn(input, init);
      if (r.status !== 423) return r;
      onWait?.();
      await new Promise((res) => setTimeout(res, everyMs));
      if (signal?.aborted) throw new Error("Stopped");
    }
  };
}

/** Ask the vision model on the graphics card. `images`: base64 JPEGs. `onWait`: something else has the card, so it's waiting its turn. */
export async function lookAt(o: { ollamaUrl: string; images: string[]; sides: string[]; hint: string; signal?: AbortSignal; fetchFn?: typeof fetch; onWait?: () => void; everyMs?: number }): Promise<ObjectLook> {
  const fetchFn = inLine(o.fetchFn ?? fetch, o.signal ?? null, o.onWait, o.everyMs);
  const chat = `${o.ollamaUrl.replace(/\/$/, "")}/api/chat`;
  const r = await fetchFn(chat, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: o.signal ?? null,
    body: JSON.stringify({
      model: VISION_MODEL,
      stream: false,
      format: lookSchema(o.images.length),
      options: { temperature: 0.1, num_predict: 900 + 150 * o.images.length, repeat_penalty: 1.1 },
      messages: [
        { role: "system", content: LOOK_SYSTEM },
        { role: "user", content: lookPrompt(o.sides, o.hint), images: o.images },
      ],
    }),
  });
  const d = (await r.json().catch(() => ({}))) as { message?: { content?: string }; error?: string };
  if (r.status === 404 || /not found/i.test(d.error ?? "")) throw new Error("no-model");
  if (!r.ok) throw new Error(d.error || `The AI engine answered with error ${r.status}.`);
  const l = parseLook(d.message?.content ?? "", o.images.length);
  if (!l) throw new Error("The AI couldn't make out the object. Say what it is, then try again.");
  const seen = await lookAngles(chat, l, o.images, o.signal ?? null, fetchFn);
  return withSizes(seen, await recall(chat, l, o.signal ?? null, fetchFn));
}

const SIDE_WORDS: Record<ViewId, string> = {
  front: "front view, seen from exactly in front, its front facing the camera",
  back: "rear view, seen from exactly behind, its back facing the camera",
  left: "side view, a pure side profile, its front pointing to the LEFT edge of the picture",
  right: "side view, a pure side profile, its front pointing to the RIGHT edge of the picture",
};

/** What the photo editor is told to draw. `refs`: how many photos it's given. Pure + tested. */
export function sidePrompt(l: ObjectLook, side: ViewId, refs = 1): string {
  // Only a size the owner typed is worth saying: the drawing is a vote against the AI's own guesses (settle_size in og_print.py).
  const s = l.sizes ? null : realSize(l);
  const wide = s ? (side === "front" || side === "back" ? s[0] : s[1]) / s[2] : 0;
  return [
    refs > 1 ? `Image 1 and image 2 are photos of the same ${l.kind}, a ${l.name}, from different angles. Use both to get its parts right.` : "",
    `Show this exact ${l.kind}, a ${l.name}, as a straight-on ${SIDE_WORDS[side]}.`,
    "Orthographic product view, camera level with its middle, no perspective, not at an angle.",
    wide ? `Seen from here it is ${wide.toFixed(2)} times as wide as it is tall.` : "",
    `Same ${l.kind}, same colours, parts and trim, true real-world proportions.`,
    "The whole object fills the picture, alone on a plain light grey background, evenly lit.",
  ].filter(Boolean).join(" ");
}

/** Photos of the object itself: one the AI is sure shows something else is left out. */
export const sameObject = (used: ViewId[], l: ObjectLook | null) => used.filter((_, i) => l?.same?.[i] !== false);

/** The side a photo shows straight on, whichever box it was added to; null when it was taken at an angle. */
function straightSide(slot: ViewId, a: Angle | undefined, nose: Nose | undefined): ViewId | null {
  if (a === "front") return "front";
  if (a === "rear") return "back";
  if (a !== "side") return null;
  return nose === "left" || nose === "right" ? nose : slot === "left" || slot === "right" ? slot : null;
}

/** `keep`: side -> the box of the photo that shows it. */
export type SidePlan = { keep: Partial<Record<ViewId, ViewId>>; draw: ViewId[]; mirror: ViewId | null };
/**
 * Which photos are used as they are and which straight-on sides the AI draws. A photo taken at an angle is only the example
 * to draw from. Pure + tested.
 */
export function planSides(used: ViewId[], l: ObjectLook): SidePlan {
  const good = sameObject(used, l);
  const keep: SidePlan["keep"] = {};
  used.forEach((v, i) => {
    const side = good.includes(v) ? straightSide(v, l.angles[i], l.noses?.[i]) : null;
    if (side) keep[side] ??= v;
  });
  const all: ViewId[] = ["front", "left", "back", "right"];
  const missing = all.filter((v) => !keep[v]);
  const sides = missing.filter((v) => v === "left" || v === "right");
  // Same on both sides: a photographed or drawn side is flipped for the other one, so they always agree.
  const mirror = l.same_sides && sides.length ? (sides.length === 2 ? "right" : sides[0]!) : null;
  return { keep, draw: missing.filter((v) => v !== mirror), mirror };
}

/** The (up to two) photos that show the most of this side: what it's drawn from. Pure + tested. */
export function drawFrom(used: ViewId[], l: ObjectLook, side: ViewId): ViewId[] {
  const good: Angle[] = side === "back" ? ["rear", "rear three-quarter", "side"] : side === "front" ? ["front", "front three-quarter", "side"] : ["side", "front three-quarter", "rear three-quarter"];
  const mark = (v: ViewId) => {
    const i = used.indexOf(v);
    const at = good.indexOf(l.angles[i]!);
    // For a side, a photo that shows that very side beats one of the other side.
    return (at < 0 ? 9 : at) + ((side === "left" || side === "right") && l.noses?.[i] !== side ? 0.5 : 0);
  };
  return [...sameObject(used, l)].sort((a, b) => mark(a) - mark(b)).slice(0, 2);
}

/** The drawing steps for the kit: two versions of each, the second for when the first comes out wrong. */
export function drawSteps(o: { look: ObjectLook; plan: SidePlan; from: (v: ViewId) => string[]; stamp: string; label: (v: ViewId) => string; seed: () => number }) {
  return o.plan.draw.map((v) => {
    const [main, other] = o.from(v);
    return {
      id: v,
      label: o.label(v),
      file: `og-print-${o.stamp}ai-${v}.png`,
      graphs: [0, 1].map(() => editWorkflow(main!, other ?? null, sidePrompt(o.look, v, other ? 2 : 1), o.seed())),
    };
  });
}

/** Cars, vans and trucks: their sides are always drawn, and the print must stand on four wheels. Pure + tested. */
export const isCar = (l: Pick<ObjectLook, "kind"> | null | undefined) => /\b(car|van|suv|truck|lorry|pickup|jeep|taxi|hatchback|saloon|sedan|coupe|convertible|automobile|vehicle)s?\b/i.test(l?.kind ?? "") && !/toy|bike|cycle/i.test(l?.kind ?? "");

/** Is it known well enough to draw the sides nobody photographed? A car always is: one angled photo came out twisted (2026-12-25). */
export const canDraw = (l: ObjectLook | null): l is ObjectLook => !!l && (isCar(l) || (l.sure !== "low" && !!sizesFor(l)));

/** The plan with the missing sides drawn first, for photos named by queuePhotoName. Null when there's nothing to draw. Pure + tested. */
export function drawnPlan(o: { look: ObjectLook | null; used: ViewId[]; stamp: string; tries: number; height_mm: number; printer: PrinterId; seed: () => number }): MakeBody | null {
  const { look, used, stamp, seed } = o;
  if (!canDraw(look)) return null;
  const label = (id: ViewId) => VIEWS.find((v) => v.id === id)!.label;
  const fileOf = (id: ViewId) => queuePhotoName(stamp, id);
  const plan = planSides(used, look);
  const draw = drawSteps({ look, plan, from: (v) => drawFrom(used, look, v).map(fileOf), stamp, label, seed });
  if (!draw.length) return null;
  const twin = plan.mirror === "left" ? "right" : "left";
  const photos: MakeBody["photos"] = VIEWS.map(({ id }) => {
    const from = plan.mirror === id ? twin : id;
    const drawn = draw.find((d) => d.id === from);
    return { id, file: drawn?.file ?? fileOf(plan.keep[from]!), cut: `og-print-${stamp}-${id}-cut.png`, label: label(id), ...(drawn || plan.mirror === id ? { drawn: true } : {}), ...(plan.mirror === id ? { mirror: true } : {}) };
  });
  const cuts = photos.map((p) => ({ id: p.id, file: p.cut }));
  const real = sizesFor(look);
  const shapes = Array.from({ length: o.tries }, () => {
    const s = seed();
    return [shapeWorkflow(cuts, s, 1536, true), shapeWorkflow(cuts, s, 1024, true)];
  });
  return { photos, draw, ...(real ? { real } : {}), ...(isCar(look) ? { car: true } : {}), cutout: cutoutWorkflow(photos.map((p) => p.file)), shapes, height_mm: o.height_mm, printer: o.printer };
}
