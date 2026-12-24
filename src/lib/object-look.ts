import { editWorkflow, type ViewId } from "./print3d";

/**
 * Print 3D looks before it builds (the owner, 2026-12-24: "Use some ai to determine what the object is and also reason with
 * the image to figure and analyse it first"). A vision model on the RTX 5080 names the object, its real size and the angle of
 * each photo. The size keeps the model from being squashed; the angle says which straight-on sides must be drawn, because the
 * shape model only understands views exactly a quarter turn apart.
 */
export const VISION_MODEL = "qwen3-vl:8b-instruct";

export const ANGLES = ["front", "front three-quarter", "side", "rear three-quarter", "rear", "top", "other"] as const;
export type Angle = (typeof ANGLES)[number];
export type ObjectLook = {
  name: string;
  kind: string;
  sure: "high" | "medium" | "low";
  clues: string;
  /** The angle of each photo, in the order sent. */
  angles: Angle[];
  /** Left and right look the same (cars, faces, bottles): one drawn side does for both. */
  same_sides: boolean;
  width_mm: number;
  length_mm: number;
  height_mm: number;
  colours: { part: string; hex: string }[];
  details: string;
};

const num = { type: "number" };
const text = (maxLength: number) => ({ type: "string", maxLength });
/** Sent as Ollama's `format`, so the answer is always this shape. */
export const lookSchema = (photos: number) => ({
  type: "object",
  properties: {
    clues: text(240),
    name: text(80),
    kind: text(30),
    sure: { type: "string", enum: ["high", "medium", "low"] },
    angles: { type: "array", minItems: photos, maxItems: photos, items: { type: "string", enum: ANGLES } },
    same_sides: { type: "boolean" },
    length_mm: num,
    width_mm: num,
    height_mm: num,
    colours: { type: "array", maxItems: 8, items: { type: "object", properties: { part: text(30), hex: { type: "string" } }, required: ["part", "hex"] } },
    details: text(300),
  },
  required: ["clues", "name", "kind", "sure", "angles", "same_sides", "length_mm", "width_mm", "height_mm", "colours", "details"],
});

export const LOOK_SYSTEM =
  "You are looking at photos of one real object that will be made into a scale model. First work out exactly what it is: read badges, plates, shapes and trim. Then use what you know about that exact make and model. Answer in JSON only.";

export function lookPrompt(sides: string[], hint: string): string {
  return [
    sides.length > 1 ? `The ${sides.length} photos were added as: ${sides.join(", ")}.` : "",
    hint.trim() ? `The owner says about it (believe this over the picture): "${hint.trim().slice(0, 300)}".` : "",
    "Fill in: clues (what you can see that identifies it), name (make, model, generation, trim), kind (car, figure, shoe, ...), sure,",
    "angles (what each photo really shows, in order: a photo that shows two sides at once is three-quarter, not front),",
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
  const angles = Array.isArray(d["angles"]) ? (d["angles"] as unknown[]) : [];
  const colours = Array.isArray(d["colours"]) ? (d["colours"] as { part?: unknown; hex?: unknown }[]) : [];
  return {
    name,
    kind: String(d["kind"] ?? "").trim().slice(0, 30) || "object",
    sure: d["sure"] === "high" || d["sure"] === "medium" ? d["sure"] : "low",
    clues: String(d["clues"] ?? "").trim().slice(0, 300),
    angles: Array.from({ length: photos }, (_, i) => (ANGLES.includes(angles[i] as Angle) ? (angles[i] as Angle) : "other")),
    same_sides: d["same_sides"] === true,
    width_mm: size(d["width_mm"]),
    length_mm: size(d["length_mm"]),
    height_mm: size(d["height_mm"]),
    colours: colours.filter((c) => /^#[0-9a-f]{6}$/i.test(String(c?.hex))).slice(0, 8).map((c) => ({ part: String(c.part ?? "").slice(0, 30), hex: String(c.hex).toLowerCase() })),
    details: String(d["details"] ?? "").trim().slice(0, 400),
  };
}

/** [width, length, height] in mm for the maker, or null when the size isn't known. Pure + tested. */
export function realSize(l: Pick<ObjectLook, "width_mm" | "length_mm" | "height_mm"> | null): [number, number, number] | null {
  if (!l) return null;
  const s: [number, number, number] = [l.width_mm, l.length_mm, l.height_mm];
  return s.every((x) => x > 0) && Math.max(...s) / Math.min(...s) <= 40 ? s : null;
}

/** Ask the vision model on the graphics card. `images`: base64 JPEGs. */
export async function lookAt(o: { ollamaUrl: string; images: string[]; sides: string[]; hint: string; signal?: AbortSignal; fetchFn?: typeof fetch }): Promise<ObjectLook> {
  const r = await (o.fetchFn ?? fetch)(`${o.ollamaUrl.replace(/\/$/, "")}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: o.signal ?? null,
    body: JSON.stringify({
      model: VISION_MODEL,
      stream: false,
      format: lookSchema(o.images.length),
      options: { temperature: 0.1, num_predict: 900, repeat_penalty: 1.1 },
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
  return l;
}

const SIDE_WORDS: Record<ViewId, string> = {
  front: "front view, seen from exactly in front, its front facing the camera",
  back: "rear view, seen from exactly behind, its back facing the camera",
  left: "side view, a pure side profile, its front pointing to the LEFT edge of the picture",
  right: "side view, a pure side profile, its front pointing to the RIGHT edge of the picture",
};

/** What the photo editor is told to draw. Pure + tested. */
export function sidePrompt(l: ObjectLook, side: ViewId): string {
  const s = realSize(l);
  const wide = s ? (side === "front" || side === "back" ? s[0] : s[1]) / s[2] : 0;
  return [
    `Show this exact ${l.kind}, a ${l.name}, as a straight-on ${SIDE_WORDS[side]}.`,
    "Orthographic product view, camera level with its middle, no perspective, not at an angle.",
    wide ? `Seen from here it is ${wide.toFixed(2)} times as wide as it is tall.` : "",
    `Same ${l.kind}, same colours, parts and trim, true real-world proportions.`,
    "The whole object fills the picture, alone on a plain light grey background, evenly lit.",
  ].filter(Boolean).join(" ");
}

/** Does this photo really show its slot straight on? */
const straight = (side: ViewId, a: Angle | undefined) => (side === "front" ? a === "front" : side === "back" ? a === "rear" : a === "side");

export type SidePlan = { keep: ViewId[]; draw: ViewId[]; mirror: ViewId | null };
/**
 * Which photos are used as they are and which straight-on sides the AI draws. A photo taken at an angle is only the example
 * to draw from. Pure + tested.
 */
export function planSides(used: ViewId[], l: ObjectLook): SidePlan {
  const keep = used.filter((v, i) => straight(v, l.angles[i]));
  const all: ViewId[] = ["front", "left", "back", "right"];
  const missing = all.filter((v) => !keep.includes(v));
  const other = (v: ViewId): ViewId => (v === "left" ? "right" : "left");
  const sides = missing.filter((v) => v === "left" || v === "right");
  // Same on both sides: a photographed or drawn side is flipped for the other one, so they always agree.
  const mirror = l.same_sides && sides.length ? (sides.length === 2 ? "right" : keep.includes(other(sides[0]!)) ? sides[0]! : null) : null;
  return { keep, draw: missing.filter((v) => v !== mirror), mirror };
}

/** The photo that shows the most of this side: what it's drawn from. Pure + tested. */
export function drawFrom(used: ViewId[], l: ObjectLook, side: ViewId): ViewId {
  const good: Angle[] = side === "back" ? ["rear", "rear three-quarter", "side"] : side === "front" ? ["front three-quarter", "front", "side"] : ["side", "front three-quarter", "rear three-quarter"];
  for (const a of good) {
    const i = l.angles.indexOf(a);
    if (i >= 0 && used[i]) return used[i]!;
  }
  return used[0]!;
}

/** The drawing steps for the kit: two versions of each, the second for when the first comes out wrong. */
export function drawSteps(o: { look: ObjectLook; plan: SidePlan; from: (v: ViewId) => string; stamp: string; label: (v: ViewId) => string; seed: () => number }) {
  return o.plan.draw.map((v) => ({
    id: v,
    label: o.label(v),
    file: `og-print-${o.stamp}ai-${v}.png`,
    graphs: [0, 1].map(() => editWorkflow(o.from(v), null, sidePrompt(o.look, v), o.seed())),
  }));
}
