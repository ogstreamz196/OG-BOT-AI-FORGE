import { describe, expect, it } from "vitest";
import { comfyOffNote } from "@/lib/comfy-progress";

const st = (tier: "ultra" | "handheld", state?: string, error = "") =>
  ({ tier, version: "1.8.2", ...(state ? { comfy: { state, error } } : {}) }) as Parameters<typeof comfyOffNote>[0];

describe("Image Studio while ComfyUI is off", () => {
  it("explains where ComfyUI is and keeps checking by itself", () => {
    expect(comfyOffNote(st("ultra", "starting"), "Pocket 4")).toMatchObject({ title: "The image engine is starting on Pocket 4.", retry: true });
    expect(comfyOffNote(st("ultra", "stopped"), "Pocket 4").body).toMatch(/restarting by itself/);
    const crashed = comfyOffNote(st("ultra", "crashed", "CUDA out of memory"), "Pocket 4");
    expect(crashed.body).toMatch(/CUDA out of memory/);
    expect(comfyOffNote(st("handheld"), "Pocket 4").title).toMatch(/needs the RTX 5080/);
    expect(comfyOffNote(st("ultra", "not_installed"), "Pocket 4").retry).toBe(false);
    expect(comfyOffNote(st("ultra"), "Pocket 4").body).toMatch(/kit 1\.8\.2/); // older kit
    expect(comfyOffNote(null, "Pocket 4").retry).toBe(true);
  });
});
