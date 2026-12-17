import { describe, expect, it } from "vitest";
import { aiMode, beastVerified } from "@/components/studio/BeastMode";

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

describe("AI mode colours", () => {
  const hw = (machine: "intel" | "pocket", tier: "ultra" | "handheld", rtx5080: boolean) =>
    ({ tier, hardware: { machine, rtx5080, tier } }) as never;
  it("gold when docked, blue on the Intel, red/blue silver on the laptop, plain when off", () => {
    expect(aiMode({ mode: "local", status: hw("pocket", "ultra", true) })).toBe("docked");
    expect(aiMode({ mode: "remote", status: hw("intel", "handheld", false) })).toBe("intel");
    expect(aiMode({ mode: "local", status: hw("pocket", "handheld", false) })).toBe("laptop");
    expect(aiMode({ mode: "none", status: null })).toBe("off");
    expect(aiMode({ mode: "direct", status: null })).toBe("off");
  });
});
