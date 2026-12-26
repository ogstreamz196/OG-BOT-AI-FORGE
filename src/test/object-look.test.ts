import { describe, expect, it } from "vitest";
import { angleFrom, drawFrom, drawSteps, lookAt, parseLook, planSides, realSize, sidePrompt, sizesFor, withSizes, type ObjectLook } from "@/lib/object-look";
import { shapeWorkflow } from "@/lib/print3d";

const smart = (over: Partial<ObjectLook> = {}): ObjectLook => ({
  name: "Smart ForTwo Brabus (453)", kind: "car", sure: "high", clues: "BRABUS badge", angles: ["front three-quarter"], same_sides: true,
  width_mm: 1663, length_mm: 2695, height_mm: 1555, colours: [{ part: "body", hex: "#ff6b00" }], details: "", ...over,
});

describe("Print 3D works out what the object is first", () => {
  it("reads the answer, and refuses nonsense", () => {
    const l = parseLook('{"name":"Smart","kind":"car","sure":"high","photos":[{"angle":"front","front_points":"camera","shows":"BRABUS badge","same_object":true},{"angle":"sideways","same_object":false}],"same_sides":true,"length_mm":2695,"width_mm":"wide","height_mm":1555,"colours":[{"part":"body","hex":"#FF6B00"},{"part":"x","hex":"red"}]}', 2)!;
    expect(l.angles).toEqual(["front", "other"]);
    expect([l.same, l.adds]).toEqual([[true, false], ["BRABUS badge", ""]]);
    expect(l.colours).toEqual([{ part: "body", hex: "#ff6b00" }]);
    expect(realSize(l)).toBeNull();
    expect(parseLook("no idea", 1)).toBeNull();
    expect(realSize(smart())).toEqual([1663, 2695, 1555]);
  });

  it("a photo taken at an angle is never used as the straight-on front", () => {
    expect(planSides(["front"], smart())).toEqual({ keep: {}, draw: ["front", "left", "back"], mirror: "right" });
    expect(planSides(["front", "right"], smart({ angles: ["front", "side"] }))).toEqual({ keep: { front: "front", right: "right" }, draw: ["back"], mirror: "left" });
    expect(planSides(["front"], smart({ angles: ["front"], same_sides: false }))).toEqual({ keep: { front: "front" }, draw: ["left", "back", "right"], mirror: null });
    expect(planSides(["front", "left", "back", "right"], smart({ angles: ["front", "side", "rear", "side"] })).draw).toEqual([]);
  });

  it("only calls a photo straight on when one face shows", () => {
    const v = (front: boolean, rear: boolean, side: boolean) => angleFrom({ front, rear, side }, "rear");
    expect([v(true, false, false), v(true, false, true), v(false, true, true), v(false, false, true), v(true, true, true)]).toEqual(["front", "front three-quarter", "rear three-quarter", "side", "rear three-quarter"]);
    expect(angleFrom({ front: true, rear: true, side: true }, "front")).toBe("front three-quarter");
  });

  it("the whole look: all photos together, then each angle, then the size by name", async () => {
    const asked: number[] = [];
    const fetchFn = (async (_u: string, init: RequestInit) => {
      const m = JSON.parse(String(init.body)).messages.at(-1) as { images?: string[]; content: string };
      asked.push(m.images?.length ?? 0);
      const photo = { angle: "rear", front_points: "right", shows: "badge", same_object: true };
      const c = m.images?.length === 2 ? { name: "Smart", kind: "car", sure: "high", photos: [photo, photo], same_sides: true, length_mm: 2500, width_mm: 1600, height_mm: 1400, colours: [] }
        : m.images ? { front_visible: true, rear_visible: false, side_visible: true, front_end_is: "at the left of the picture", bbox_2d: [300, 200, 900, 900] } : { length_mm: 2700, width_mm: 1660, height_mm: 1550 };
      return new Response(JSON.stringify({ message: { content: JSON.stringify(c) } }));
    }) as unknown as typeof fetch;
    const l = await lookAt({ ollamaUrl: "http://x", images: ["a", "b"], sides: ["Front", "Back"], hint: "", fetchFn });
    expect(asked).toEqual([2, 1, 1, 0, 0, 0]);
    expect([l.angles, l.noses]).toEqual([["front three-quarter", "front three-quarter"], ["left", "left"]]);
    expect(l.boxes).toEqual([[300, 200, 900, 900], [300, 200, 900, 900]]);
    expect(l.sizes).toHaveLength(2);
  });

  it("four photos of the same car: each goes to the side it shows, and a stranger is left out", () => {
    const l = smart({ angles: ["side", "front three-quarter", "rear", "front"], noses: ["right", "left", "away", "camera"], same: [true, true, true, false] });
    const used = ["front", "left", "back", "right"] as const;
    expect(planSides([...used], l)).toEqual({ keep: { right: "front", back: "back" }, draw: ["front"], mirror: "left" });
    expect(drawFrom([...used], l, "front")).toEqual(["left", "front"]);
  });

  it("draws each side from the photo that shows most of it, with the real proportions", () => {
    const l = smart({ angles: ["front three-quarter", "rear three-quarter"] });
    expect(drawFrom(["front", "back"], l, "back")).toEqual(["back", "front"]);
    expect(drawFrom(["front", "back"], l, "left")).toEqual(["front", "back"]);
    expect(sidePrompt(l, "left")).toContain("1.73 times as wide as it is tall");
    const steps = drawSteps({ look: l, plan: planSides(["front", "back"], l), from: () => ["p.png", "q.png"], stamp: "mabc1234", label: (v) => v, seed: () => 7 });
    expect(steps.map((s) => s.file)).toEqual(["og-print-mabc1234ai-front.png", "og-print-mabc1234ai-left.png", "og-print-mabc1234ai-back.png"]);
    expect(steps.every((s) => s.graphs.length === 2)).toBe(true);
    expect(steps[0]!.graphs[0]!["load1"]!.inputs["image"]).toBe("q.png");
    expect(String(steps[0]!.graphs[0]!["ask"]!.inputs["text"])).toContain("Image 1 and image 2 are photos of the same car");
  });

  it("drawn sides are built with a flat camera, photos with the measured one", () => {
    const v = [{ id: "front" as const, file: "a.png" }, { id: "left" as const, file: "b.png" }];
    const fov = (drawn: boolean) => Object.values(shapeWorkflow(v, 1, 1536, drawn)).find((n) => n.class_type === "Pixal3DMultiViewConditioning")!.inputs["fov"];
    expect(fov(true)).toBe(20);
    expect(fov(false)).toEqual(["fov", 0]);
  });

  it("weighs two answers for the size, unless the owner typed one", () => {
    const l = withSizes(smart({ width_mm: 1360, length_mm: 2480, height_mm: 1570 }), [[1630, 2780, 1480], [1740, 2980, 1480], [1730, 2980, 1450]]);
    expect(sizesFor(l)).toEqual([[1360, 2480, 1570], [1730, 2980, 1480]]);
    expect([l.width_mm, l.length_mm, l.height_mm]).toEqual([1534, 2719, 1524]);
    expect(sidePrompt(l, "left")).not.toContain("times as wide");
    expect(sizesFor(smart())).toEqual([1663, 2695, 1555]);
    expect(withSizes(smart(), [])).toEqual(smart());
  });

  it("says plainly when the model isn't there yet", async () => {
    const fetchFn = (async () => new Response('{"error":"model not found"}', { status: 404 })) as typeof fetch;
    await expect(lookAt({ ollamaUrl: "http://x", images: ["a"], sides: ["Front"], hint: "", fetchFn })).rejects.toThrow("no-model");
  });

  it("waits its turn while a print has the card", async () => {
    let n = 0;
    const waits: number[] = [];
    const fetchFn = (async () => (++n < 3 ? new Response('{"error":"busy"}', { status: 423 }) : new Response('{"error":"model not found"}', { status: 404 }))) as typeof fetch;
    await expect(lookAt({ ollamaUrl: "http://x", images: ["a"], sides: ["Front"], hint: "", fetchFn, everyMs: 1, onWait: () => waits.push(n) })).rejects.toThrow("no-model");
    expect(waits).toEqual([1, 2]);
  });
});
