import { describe, expect, it } from "vitest";
import { drawFrom, drawSteps, lookAt, parseLook, planSides, realSize, sidePrompt, sizesFor, withSizes, type ObjectLook } from "@/lib/object-look";
import { shapeWorkflow } from "@/lib/print3d";

const smart = (over: Partial<ObjectLook> = {}): ObjectLook => ({
  name: "Smart ForTwo Brabus (453)", kind: "car", sure: "high", clues: "BRABUS badge", angles: ["front three-quarter"], same_sides: true,
  width_mm: 1663, length_mm: 2695, height_mm: 1555, colours: [{ part: "body", hex: "#ff6b00" }], details: "", ...over,
});

describe("Print 3D works out what the object is first", () => {
  it("reads the answer, and refuses nonsense", () => {
    const l = parseLook('{"name":"Smart","kind":"car","sure":"high","angles":["front","sideways"],"same_sides":true,"length_mm":2695,"width_mm":"wide","height_mm":1555,"colours":[{"part":"body","hex":"#FF6B00"},{"part":"x","hex":"red"}]}', 2)!;
    expect(l.angles).toEqual(["front", "other"]);
    expect(l.colours).toEqual([{ part: "body", hex: "#ff6b00" }]);
    expect(realSize(l)).toBeNull();
    expect(parseLook("no idea", 1)).toBeNull();
    expect(realSize(smart())).toEqual([1663, 2695, 1555]);
  });

  it("a photo taken at an angle is never used as the straight-on front", () => {
    expect(planSides(["front"], smart())).toEqual({ keep: [], draw: ["front", "left", "back"], mirror: "right" });
    expect(planSides(["front", "right"], smart({ angles: ["front", "side"] }))).toEqual({ keep: ["front", "right"], draw: ["back"], mirror: "left" });
    expect(planSides(["front"], smart({ angles: ["front"], same_sides: false }))).toEqual({ keep: ["front"], draw: ["left", "back", "right"], mirror: null });
    expect(planSides(["front", "left", "back", "right"], smart({ angles: ["front", "side", "rear", "side"] })).draw).toEqual([]);
  });

  it("draws each side from the photo that shows most of it, with the real proportions", () => {
    const l = smart({ angles: ["front three-quarter", "rear three-quarter"] });
    expect(drawFrom(["front", "back"], l, "back")).toBe("back");
    expect(drawFrom(["front", "back"], l, "left")).toBe("front");
    expect(sidePrompt(l, "left")).toContain("1.73 times as wide as it is tall");
    const steps = drawSteps({ look: l, plan: planSides(["front", "back"], l), from: () => "p.png", stamp: "mabc1234", label: (v) => v, seed: () => 7 });
    expect(steps.map((s) => s.file)).toEqual(["og-print-mabc1234ai-front.png", "og-print-mabc1234ai-left.png", "og-print-mabc1234ai-back.png"]);
    expect(steps.every((s) => s.graphs.length === 2)).toBe(true);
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
});
