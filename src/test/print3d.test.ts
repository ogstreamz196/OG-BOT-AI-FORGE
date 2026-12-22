import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { comfyCanPrint, cutoutWorkflow, frameViews, maskBox, nodeFiles, outOfMemory, PIXAL, shapeWorkflow, touchesEdge } from "@/lib/print3d";

const cls = (g: ReturnType<typeof shapeWorkflow>) => Object.values(g).map((n) => n.class_type);

describe("print 3D workflows", () => {
  it("one photo uses the single-photo model, several use the multi-photo one", () => {
    const one = shapeWorkflow([{ id: "front", file: "f.png" }], 1);
    expect(one["model"]!.inputs["unet_name"]).toBe(PIXAL.single);
    expect(cls(one)).toContain("Pixal3DConditioning");
    const two = shapeWorkflow([{ id: "front", file: "f.png" }, { id: "back", file: "b.png" }], 1);
    expect(two["model"]!.inputs["unet_name"]).toBe(PIXAL.multi);
    expect(two["look"]!.inputs).toMatchObject({ front: ["front", 0], back: ["back", 0] });
  });
  it("every link points at a node that exists, and it ends as a closed solid", () => {
    for (const g of [cutoutWorkflow(["a.png", "b.png"]), shapeWorkflow([{ id: "front", file: "f.png" }], 1)])
      for (const n of Object.values(g))
        for (const v of Object.values(n.inputs)) if (Array.isArray(v)) expect(g).toHaveProperty(String(v[0]));
    const g = shapeWorkflow([{ id: "front", file: "f.png" }], 1, 1024);
    expect(g["solid"]!.inputs["sign_mode"]).toBe("solid");
    expect(g["save"]!.inputs["mesh"]).toEqual(["solid", 0]);
    expect(g["up"]!.inputs["target_resolution"]).toBe(1024);
  });
  it("asks the kit for exactly the model files the workflow uses", () => {
    const kit = readFileSync("scripts/og_print.py", "utf8");
    for (const f of Object.values(PIXAL)) expect(kit).toContain(`"${f}"`);
  });
  it("spots a ComfyUI that's too old", () => {
    const info = Object.fromEntries(["RemoveBackground", "Pixal3DConditioning", "Pixal3DMultiViewConditioning", "Trellis2UpsampleStage", "MoGeInference", "SaveGLB"].map((k) => [k, {}]));
    expect(comfyCanPrint({ ...info, RemeshMesh: { sign_mode: ["udf", "solid"] } })).toBe(true);
    expect(comfyCanPrint({ ...info, RemeshMesh: { sign_mode: ["udf"] } })).toBe(false);
    expect(comfyCanPrint(null)).toBe(false);
  });
  it("reads a node's own files from the history", () => {
    const h = { p: { outputs: { save: { "3d": [{ filename: "x.glb", subfolder: "3d", type: "output" }] }, mask0: { images: [{ filename: "m.png", type: "temp" }] } } } };
    expect(nodeFiles(h, "p", "save")).toEqual([{ filename: "x.glb", subfolder: "3d", type: "output" }]);
    expect(nodeFiles(h, "p", "mask0")[0]).toEqual({ filename: "m.png", subfolder: "", type: "temp" });
    expect(nodeFiles(h, "nope", "save")).toEqual([]);
  });
  it("knows a memory error, so it can retry at medium detail", () => {
    expect(outOfMemory("The GPU ran out of memory. Use the 8-bit Flux…")).toBe(true);
    expect(outOfMemory("A model file is missing")).toBe(false);
  });
});

describe("photo framing", () => {
  it("keeps the same scale in every view of something long, like a car", () => {
    // Side view 400x100, front view 180x100 (same car, photos at different zoom: 2x)
    const [side, front] = frameViews([{ x: 10, y: 10, w: 400, h: 100 }, { x: 0, y: 0, w: 360, h: 200 }]);
    expect(400 * side!.scale).toBeCloseTo(1024 / 1.1);
    expect(100 * side!.scale).toBeCloseTo(200 * front!.scale); // equally tall in both
    expect(360 * front!.scale).toBeLessThan(400 * side!.scale);
  });
  it("centres a tall object and fills the frame", () => {
    const [f] = frameViews([{ x: 100, y: 50, w: 100, h: 300 }]);
    expect(300 * f!.scale).toBeCloseTo(1024 / 1.1);
    expect(f!.dx + 150 * f!.scale).toBeCloseTo(512);
    expect(f!.dy + 200 * f!.scale).toBeCloseTo(512);
  });
  it("finds the object, and refuses an empty or full mask", () => {
    const px = new Uint8Array(20 * 20 * 4);
    expect(maskBox(px, 20, 20)).toBeNull();
    for (let y = 5; y < 15; y++) for (let x = 3; x < 9; x++) px[(y * 20 + x) * 4] = 255;
    expect(maskBox(px, 20, 20)).toEqual({ x: 3, y: 5, w: 6, h: 10 });
    expect(maskBox(px.fill(255), 20, 20)).toBeNull();
  });
  it("notices an object cut off by the photo", () => {
    expect(touchesEdge({ x: 0, y: 50, w: 50, h: 50 }, 200, 200)).toBe(true);
    expect(touchesEdge({ x: 50, y: 50, w: 50, h: 50 }, 200, 200)).toBe(false);
  });
});
