import { describe, expect, it } from "vitest";
import { beastVerified } from "@/components/studio/BeastMode";

const st = (tier: "ultra" | "handheld", rtx5080: boolean) =>
  ({ tier, hardware: { rtx5080, tier, gpu: "NVIDIA GeForce RTX 5080", vram_gb: 15.9 } }) as never;

describe("beast mode is verified only by a live RTX 5080", () => {
  it("needs a drive server that answers and reports the docked 5080", () => {
    expect(beastVerified({ mode: "local", status: st("ultra", true) })).toBe(true);
    expect(beastVerified({ mode: "remote", status: st("ultra", true) })).toBe(true);
    expect(beastVerified({ mode: "local", status: st("handheld", false) })).toBe(false);
    expect(beastVerified({ mode: "direct", status: null })).toBe(false);
    expect(beastVerified({ mode: "none", status: st("ultra", true) })).toBe(false);
  });
});
