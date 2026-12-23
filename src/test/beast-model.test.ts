import { describe, expect, it } from "vitest";
import { overAutoCap, overLimit, pickModel, sizeB } from "@/lib/orchestrator";
import { promotion } from "@/lib/models";
import { thinkingFor } from "@/lib/local-ai";
import { beastNote } from "@/lib/drive-link";

// Kit 1.9.24 (the owner, 2026-12-23: "download new model when it connects"): gpt-oss:20b downloads by itself in
// beast mode and becomes the lead coder; it fits the 16 GB card like a 14B even though its tag says 20b.
describe("gpt-oss:20b in beast mode", () => {
  it("fits like a 14B, but never on the Intel", () => {
    expect(sizeB("gpt-oss:20b")).toBe(14);
    expect(overLimit("gpt-oss:20b")).toBe(false);
    expect(overLimit("gpt-oss:120b")).toBe(true);
    expect(overLimit("qwen2.5-coder:32b")).toBe(true);
    expect(overAutoCap("gpt-oss:20b", 4)).toBe(true); // the Intel's smooth cap
    expect(overAutoCap("gpt-oss:20b", 14)).toBe(false);
  });

  it("leads code once it's installed, with the old coder as fallback", () => {
    expect(pickModel("code", ["qwen2.5-coder:14b", "gpt-oss:20b", "llama3.2:3b"])).toBe(
      "gpt-oss:20b",
    );
    expect(pickModel("code", ["qwen2.5-coder:14b", "llama3.2:3b"])).toBe("qwen2.5-coder:14b");
    // The router and quick helpers stay on small models: gpt-oss thinks first, which they can't wait for.
    expect(pickModel("chat", ["gpt-oss:20b", "llama3.2:3b"])).toBe("llama3.2:3b");
  });

  it("takes over once from the old default, never from a choice made by hand", () => {
    const live = ["qwen2.5-coder:14b", "gpt-oss:20b"];
    expect(promotion(live, "qwen2.5-coder:14b")).toEqual({
      active: "gpt-oss:20b",
      promoted: ["gpt-oss:20b"],
    });
    expect(promotion(live, null)).toEqual({ active: "gpt-oss:20b", promoted: ["gpt-oss:20b"] });
    expect(promotion(live, "deepseek-r1:14b")).toBeNull();
    expect(promotion(live, "qwen2.5-coder:14b", ["gpt-oss:20b"])).toBeNull(); // already done once
    expect(promotion(["qwen2.5-coder:14b"], "qwen2.5-coder:14b")).toBeNull(); // not downloaded yet
  });

  it("keeps gpt-oss's thinking short so a capped answer is never empty", () => {
    expect(thinkingFor("gpt-oss:20b", 400)).toEqual({ think: "low", num_predict: 1936 });
    expect(thinkingFor("qwen2.5-coder:14b", 2048)).toEqual({ num_predict: 2048 });
  });

  it("says where the download is up to in Settings → Machines", () => {
    expect(beastNote(null)).toBeNull();
    expect(beastNote({ model: null, ok: true, note: "ready" })).toBeNull();
    expect(beastNote({ model: "gpt-oss:20b", ok: false, note: "downloading" })).toMatch(
      /Downloading gpt-oss:20b/,
    );
    expect(
      beastNote({ model: "gpt-oss:20b", ok: false, note: "waiting for the RTX 5080 (beast mode)" }),
    ).toMatch(/waiting for the RTX 5080/);
  });
});
