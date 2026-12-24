import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { planEngines, txt2imgWorkflow, RTX5080_PICKS, type Inventory } from "@/lib/image-gen";
import { readHistory, queuePosition, comfyErrorText, watchRender } from "@/lib/comfy-progress";
import { comfyRefusal } from "@/lib/music-video";
import { ImageGen, RenderPanel } from "@/components/studio/ImageGen";

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const inv: Inventory = {
  checkpoints: ["sd_xl_base_1.0.safetensors", "juggernautXL_v9.safetensors", "dreamshaperXL_turbo.safetensors", "flux1-dev-fp8.safetensors", "svd_xt.safetensors"],
  unets: ["flux1-dev.safetensors", "z_image_turbo_bf16.safetensors"],
  clips: ["t5xxl_fp16.safetensors", "t5xxl_fp8_e4m3fn.safetensors", "clip_l.safetensors", "qwen_3_4b.safetensors"],
  vaes: ["ae.safetensors"],
};

describe("engine plan", () => {
  it("beast mode: Z-Image first, then Flux in 8-bit with the 8-bit T5", () => {
    const p = planEngines(inv, { beast: true, vramGb: 16 });
    expect(p[0]!.arch).toBe("zimage");
    expect(p[0]!.steps).toBe(8);
    const flux = p.find((c) => c.arch === "flux")!;
    expect(flux.flux!.clipT5).toBe("t5xxl_fp8_e4m3fn.safetensors");
    expect(flux.weightDtype).toBe("fp8_e4m3fn");
    const names = p.filter((c) => c.arch === "sdxl").map((c) => c.checkpoint);
    expect(names).not.toContain("svd_xt.safetensors");
    expect(names).not.toContain("flux1-dev-fp8.safetensors");
  });
  it("without the GPU: fast models come first", () => {
    const p = planEngines(inv, { beast: false, vramGb: null });
    expect(p[0]!.speed).toBe("fast");
    expect(p[p.length - 1]!.arch).toBe("flux");
  });
  it("nothing installed: empty plan", () => {
    expect(planEngines({ checkpoints: [], unets: [], clips: [], vaes: [] }, { beast: true, vramGb: 16 })).toEqual([]);
  });
  it("FLUX.2 Klein (Print 3D's photo editor) is never taken for FLUX.1", () => {
    // The Pocket's files on 24 Dec: "mat1 and mat2 shapes cannot be multiplied (512x4096 and 7680x3072)".
    const pocket: Inventory = {
      checkpoints: ["sd_xl_base_1.0.safetensors"],
      unets: ["flux-2-klein-4b.safetensors", "pixal3d_int8_convrot.safetensors", "z_image_turbo_bf16.safetensors"],
      clips: ["clip_l.safetensors", "qwen_3_4b.safetensors", "t5xxl_fp8_e4m3fn.safetensors"],
      vaes: ["ae.safetensors", "flux2-vae.safetensors", "trellis_2_shape_vae_bf16.safetensors"],
    };
    const p = planEngines(pocket, { beast: true, vramGb: 16 });
    expect(p.map((c) => c.id)).toEqual(["zimage", "flux2", "ckpt:sd_xl_base_1.0.safetensors"]);
    const k = p[1]!;
    expect(k.flux).toEqual({ unet: "flux-2-klein-4b.safetensors", clipT5: "qwen_3_4b.safetensors", clipL: "", vae: "flux2-vae.safetensors" });
    const base = { prompt: "a car", styleId: "cinematic", width: 1344, height: 768, seed: 1, batch: 1, arch: "flux" as const };
    const good = txt2imgWorkflow({ ...base, steps: k.steps, cfg: k.cfg, sampler: k.sampler, scheduler: k.scheduler, flux: k.flux!, weightDtype: "default" });
    // A chat or picture saved with the wrong parts renders the same way.
    const old = txt2imgWorkflow({ ...base, steps: 20, cfg: 3.5, sampler: "euler", scheduler: "simple", weightDtype: "fp8_e4m3fn",
      flux: { unet: "flux-2-klein-4b.safetensors", clipT5: "t5xxl_fp8_e4m3fn.safetensors", clipL: "clip_l.safetensors", vae: "ae.safetensors" } });
    expect(old).toEqual(good);
    expect(JSON.stringify(good)).not.toMatch(/t5xxl|clip_l|"ae\./);
    expect(planEngines({ ...pocket, vaes: ["ae.safetensors"] }, { beast: true, vramGb: 16 }).some((c) => c.arch === "flux")).toBe(false);
  });
  it("recommends picks for the RTX 5080", () => {
    expect(RTX5080_PICKS[0]!.name).toMatch(/Z-Image/);
  });
});

describe("Z-Image workflow", () => {
  it("matches the official template", () => {
    const g = txt2imgWorkflow({
      arch: "zimage", prompt: "a cat", styleId: "none", width: 1024, height: 1024, steps: 8, cfg: 1, sampler: "res_multistep", scheduler: "simple", seed: 1, batch: 1,
      zimage: { unet: "z_image_turbo_bf16.safetensors", clip: "qwen_3_4b.safetensors", vae: "ae.safetensors" },
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    const types = Object.values(g).map((n) => n.class_type);
    expect(types).toEqual(expect.arrayContaining(["UNETLoader", "CLIPLoader", "ModelSamplingAuraFlow", "ConditioningZeroOut", "EmptySD3LatentImage", "KSampler", "SaveImage"]));
    expect(Object.values(g).find((n) => n.class_type === "CLIPLoader")!.inputs["type"]).toBe("lumina2");
  });
});

describe("render progress", () => {
  it("reads errors out of history in plain words", () => {
    const h = { p1: { status: { status_str: "error", completed: false, messages: [["execution_error", { exception_message: "CUDA out of memory. Tried to allocate" }]] }, outputs: {} } };
    const r = readHistory(h, "p1");
    expect(r.error).toMatch(/ran out of memory/);
    expect(comfyErrorText({ exception_message: "Value not in list: unet_name: 'x' not in []" })).toMatch(/file/i);
  });
  it("finds the queue position", () => {
    const q = { queue_running: [[1, "a"]], queue_pending: [[2, "b"], [3, "c"]] };
    expect(queuePosition(q, "a")).toEqual({ running: true, ahead: 0 });
    expect(queuePosition(q, "c").ahead).toBe(2);
    expect(queuePosition(q, "z")).toEqual({ running: false, ahead: null });
  });
  it("waits as long as it takes and returns the images (no fixed time-out)", async () => {
    let polls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => {
      const url = String(u);
      if (url.includes("/og/comfy/progress")) return new Response(JSON.stringify({ known: true, node: "8", value: polls, max: 8 }));
      if (url.includes("/queue")) return new Response(JSON.stringify({ queue_running: [[1, "p1"]], queue_pending: [] }));
      polls++;
      if (polls < 4) return new Response("{}");
      return new Response(JSON.stringify({ p1: { status: { status_str: "success", completed: true }, outputs: { "10": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } } } }));
    });
    const seen: string[] = [];
    const res = await watchRender("http://comfy.test", "p1", { graph: { "8": { class_type: "KSampler" } }, pollMs: 1, driveBase: "http://drive.test", onStatus: (s) => seen.push(s.phase) });
    expect(res.images).toHaveLength(1);
    expect(seen).toContain("sampling");
    expect(seen).toContain("done");
  });
  it("says when ComfyUI lost the job", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) =>
      String(u).includes("/queue") ? new Response(JSON.stringify({ queue_running: [], queue_pending: [] })) : new Response("{}"),
    );
    const res = await watchRender("http://comfy.test", "p1", { pollMs: 1, lostMs: 5 });
    expect(res.error).toMatch(/lost this job/);
  });
  it("Stop cancels the job in ComfyUI", async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(u)}`);
      return String(u).includes("/queue") && !init?.method ? new Response(JSON.stringify({ queue_running: [[1, "p1"]], queue_pending: [] })) : new Response("{}");
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const res = await watchRender("http://comfy.test", "p1", { pollMs: 5, signal: ac.signal });
    expect(res.cancelled).toBe(true);
    expect(calls).toContain("POST http://comfy.test/interrupt");
  });
  it("explains a refused job", async () => {
    const res = new Response(JSON.stringify({ error: { message: "Prompt outputs failed validation" }, node_errors: { "1": { errors: [{ message: "Value not in list", details: "unet_name: 'flux1-dev.safetensors' not in []" }] } } }), { status: 400 });
    expect(await comfyRefusal(res)).toMatch(/can't find a model file/);
  });
});

describe("Image Studio flow", () => {
  it("shows live stage and step progress", () => {
    render(<RenderPanel status={{ phase: "sampling", text: "Rendering · step 3 of 8", step: 3, steps: 8, elapsedMs: 9000, etaMs: 15000 }} elapsed={9} onStop={() => {}} />);
    expect(screen.getByText("Rendering · step 3 of 8")).toBeInTheDocument();
    expect(screen.getByText(/~15s left/)).toBeInTheDocument();
  });
  it("scans the drive, picks the best engine and rescans on Refresh", async () => {
    let infoCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => {
      const url = String(u);
      if (url.includes("/object_info")) {
        infoCalls++;
        const opt = (xs: string[]) => [xs];
        return new Response(
          JSON.stringify({
            CheckpointLoaderSimple: { input: { required: { ckpt_name: opt(inv.checkpoints) } } },
            UNETLoader: { input: { required: { unet_name: opt(inv.unets) } } },
            DualCLIPLoader: { input: { required: { clip_name1: opt(inv.clips), clip_name2: opt(inv.clips) } } },
            CLIPLoader: { input: { required: { clip_name: opt(inv.clips) } } },
            VAELoader: { input: { required: { vae_name: opt(inv.vaes) } } },
          }),
        );
      }
      return new Response("{}");
    });
    render(<ImageGen />);
    await act(async () => {});
    expect(await screen.findByText("best")).toBeInTheDocument();
    const before = infoCalls;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    });
    await act(async () => {});
    expect(infoCalls).toBeGreaterThan(before);
  });
});
