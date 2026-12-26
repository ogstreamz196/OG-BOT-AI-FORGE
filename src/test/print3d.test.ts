import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BED, comfyCanPrint, comfyWaitVerdict, cutoutWorkflow, editPrompt, editWorkflow, EDITOR, fitShare, frameViews, looksWrong, maskBox, nodeFiles, outOfMemory, PIXAL, PRINTERS, shapeWorkflow, touchesEdge, waitForComfy } from "@/lib/print3d";

const cls = (g: ReturnType<typeof shapeWorkflow>) => Object.values(g).map((n) => n.class_type);

describe("H3C, detail and words", () => {
  it("starts on the H3C and knows its size, like the kit", () => {
    expect(PRINTERS[0].id).toBe("h3c");
    expect(readFileSync("scripts/og_print.py", "utf8")).toContain(`"h3c": (${BED.h3c!.join(", ")}), "h3c_fine": (${BED.h3c_fine!.join(", ")})`);
    expect(fitShare([318, 329, 100], "h3c")).toBeGreaterThanOrEqual(1); // turned a quarter
    expect(fitShare([100, 100, 650], "h3c")).toBeCloseTo(0.5);
    expect(fitShare([900, 900, 900], "fdm")).toBeGreaterThan(1);
  });
  it("keeps fine detail: the solid is snapped back to the shape, never smoothed", () => {
    expect(shapeWorkflow([{ id: "front", file: "f.png" }], 1)["solid"]!.inputs).toMatchObject({ project_back: 1, smooth_iters: 0 });
  });
  it("the edited front guides the other sides", () => {
    const one = editWorkflow("front.png", null, "x", 1), two = editWorkflow("back.png", "new.png", "x", 1);
    expect(one["guide"]!.inputs["positive"]).toEqual(["pos0", 0]);
    expect(two["guide"]!.inputs["positive"]).toEqual(["pos1", 0]);
    expect(two["pos1"]!.inputs["conditioning"]).toEqual(["pos0", 0]);
    expect(editPrompt("Add a hat. ", "Front", false)).toMatch(/^Add a hat\. Keep/);
    expect(editPrompt("Add a hat", "Back", true)).toContain("the back view");
    const kit = readFileSync("scripts/og_print.py", "utf8");
    for (const f of Object.values(EDITOR)) expect(kit).toContain(`"${f}"`);
  });
});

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
    for (const g of [cutoutWorkflow(["a.png", "b.png"]), editWorkflow("s.png", "f.png", "x", 1), shapeWorkflow([{ id: "front", file: "f.png" }], 1)])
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
    expect(outOfMemory("[enforce fail at alloc_cpu.cpp:117] data. DefaultCPUAllocator: not enough memory")).toBe(true);
  });

  it("never calls a model ready that doesn't look like its photos", () => {
    const report = { ok: true, status: "ready" as const, reasons: [], notes: [] };
    expect(looksWrong(report, 0.27)).toBe(true); // the mushroom
    expect(looksWrong(report, 0.76)).toBe(false); // the corgi
    expect(looksWrong(report, null)).toBe(false);
    expect(looksWrong({ ...report, unlike: true }, null)).toBe(true);
    expect(looksWrong({ ...report, ok: false, status: "blocked" }, 0.1)).toBe(false);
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

describe("waiting for ComfyUI (the owner, 2026-12-24: \"ComfyUI isn't answering\" with everything connected)", () => {
  it("names the real reason instead of a generic message", () => {
    expect(comfyWaitVerdict(503, { forge_off: true })).toEqual({ wait: false, error: expect.stringContaining("game mode") });
    expect(comfyWaitVerdict(503, { state: "needs_dock" })).toEqual({ wait: false, error: expect.stringContaining("isn't docked") });
    expect(comfyWaitVerdict(503, { state: "not_installed" })).toEqual({ wait: false, error: expect.stringContaining("1-click setup") });
    const crashed = comfyWaitVerdict(503, { state: "crashed", detail: "CUDA out of memory" });
    expect(crashed).toEqual({ wait: false, error: expect.stringContaining("Last error: CUDA out of memory") });
    expect(comfyWaitVerdict(401, { error: "sign in with a D.EV account" })).toEqual({ wait: false, error: expect.stringContaining("signed in") });
  });
  it("keeps waiting while it starts, restarts or the link blinks", () => {
    expect(comfyWaitVerdict(503, { state: "starting" })).toEqual({ wait: true });
    expect(comfyWaitVerdict(503, { state: "stopped" })).toEqual({ wait: true });
    expect(comfyWaitVerdict(502, { error: "engine not running" })).toEqual({ wait: true });
    expect(comfyWaitVerdict(null, null)).toEqual({ wait: true });
  });
  it("waits for ComfyUI to come up, then returns its node list", async () => {
    const answers = [
      new Response(JSON.stringify({ error: "ComfyUI is not running", state: "starting" }), { status: 503 }),
      new Response(JSON.stringify({ error: "ComfyUI is not running", state: "starting" }), { status: 503 }),
      new Response(JSON.stringify({ RemeshMesh: {} }), { status: 200 }),
    ];
    const waits: number[] = [];
    const info = await waitForComfy("http://x/comfy", { pollMs: 1, fetchFn: async () => answers.shift()!, onWait: (s) => waits.push(s) });
    expect(info).toEqual({ RemeshMesh: {} });
    expect(waits.length).toBe(2);
  });
  it("stops waiting with the reason when it can't start", async () => {
    const fetchFn = async () => new Response(JSON.stringify({ state: "crashed", detail: "torch not compiled with CUDA" }), { status: 503 });
    await expect(waitForComfy("http://x/comfy", { pollMs: 1, fetchFn })).rejects.toThrow(/keeps stopping.*torch not compiled/);
  });
  it("gives up after the time limit", async () => {
    const fetchFn = async () => { throw new TypeError("Failed to fetch"); };
    await expect(waitForComfy("http://x/comfy", { pollMs: 1, timeoutMs: 5, fetchFn })).rejects.toThrow(/didn't start within 3 minutes/);
  });
});
