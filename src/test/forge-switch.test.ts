import { describe, expect, it } from "vitest";
import { paramsB, quickShareUrl, usableForAi, type DriveStatus } from "@/lib/drive-link";

const st = (extra: Partial<DriveStatus> = {}) =>
  ({ hardware: { tier: "handheld", rtx5080: false }, tier: "handheld", ...extra }) as unknown as DriveStatus;

describe("Forge OFF (game mode)", () => {
  it("never sends AI to a machine whose Forge is off", () => {
    const out = usableForAi([
      { id: "pocket", base: "http://127.0.0.1:11500", status: st(), here: true },
      { id: "intel", base: "https://x.trycloudflare.com", status: st({ forge_off: true }), here: false },
    ]);
    expect(out.map((f) => f.id)).toEqual(["pocket"]);
  });

  it("while this computer games, AI goes to the Intel only over the home Wi-Fi", () => {
    const pocketOff = { id: "pocket" as const, base: "http://127.0.0.1:11500", status: st({ forge_off: true }), here: true };
    expect(
      usableForAi([pocketOff, { id: "intel", base: "https://x.trycloudflare.com", status: st(), here: false }]),
    ).toEqual([]);
    expect(
      usableForAi([pocketOff, { id: "intel", base: "http://127.0.0.1:11500/lan/intel", status: st(), here: false, lan: true }]).map(
        (f) => f.id,
      ),
    ).toEqual(["intel"]);
  });
});

describe("quick jobs to the Intel over home Wi-Fi", () => {
  const base = "http://127.0.0.1:11500";
  const link = {
    mode: "local" as const,
    base,
    helper: { id: "intel" as const, base: `${base}/lan/intel`, remote: false, lan: true },
    helperModels: ["qwen3:4b", "llama3.2:3b", "qwen2.5-coder:3b"],
  };
  const chat = `${base}/ollama/api/chat`;

  it("sends small models to the Intel when it has them", () => {
    expect(quickShareUrl(chat, "qwen3:4b", link, false)).toBe(`${base}/lan/intel/ollama/api/chat`);
    expect(quickShareUrl(chat, "llama3.2", link, false)).toBeNull(); // no size, not busy: stays
  });

  it("keeps heavy models here unless this machine is busy and the Intel has them", () => {
    expect(quickShareUrl(chat, "qwen2.5-coder:14b", link, false)).toBeNull();
    expect(quickShareUrl(chat, "qwen2.5-coder:14b", link, true)).toBeNull(); // Intel doesn't have it
    expect(quickShareUrl(chat, "qwen2.5-coder:3b", link, true)).toBe(`${base}/lan/intel/ollama/api/chat`);
  });

  it("never over the internet, and never model lists or pulls", () => {
    expect(quickShareUrl(chat, "qwen3:4b", { ...link, helper: { ...link.helper, lan: false } }, false)).toBeNull();
    expect(quickShareUrl(`${base}/ollama/api/tags`, "qwen3:4b", link, false)).toBeNull();
    expect(quickShareUrl(`${base}/ollama/api/pull`, "qwen3:4b", link, false)).toBeNull();
  });

  it("never sends the Intel's work to the Pocket, which is only the fallback", () => {
    const onIntel = { ...link, helper: { ...link.helper, id: "pocket" as const, base: `${base}/lan/pocket` } };
    expect(quickShareUrl(chat, "qwen3:4b", onIntel, true)).toBeNull();
  });

  it("reads model sizes", () => {
    expect(paramsB("qwen2.5:1.5b")).toBe(1.5);
    expect(paramsB("phi4-mini")).toBeNull();
  });
});
