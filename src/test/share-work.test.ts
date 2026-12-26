import { describe, expect, it } from "vitest";
import { shareUrl, setGpuBusy, isGpuBusy, type DriveLink, type DriveStatus } from "@/lib/drive-link";

const status = (ultra: boolean) =>
  ({ hardware: { gpu: ultra ? "RTX 5080" : null, vram_gb: ultra ? 16 : 0, rtx5080: ultra, tier: ultra ? "ultra" : "handheld" }, tier: ultra ? "ultra" : "handheld" }) as unknown as DriveStatus;
const link = (ultra: boolean, helper: NonNullable<DriveLink["helper"]> | null): DriveLink => ({ mode: "local", base: "http://127.0.0.1:11500", status: status(ultra), message: "", helper });
const intel = { id: "intel" as const, base: "https://intel.trycloudflare.com", remote: true };

describe("sharing the work across machines", () => {
  it("sends chat to the Intel PC while the RTX 5080 renders", () => {
    expect(shareUrl("http://127.0.0.1:11500/ollama/api/chat", link(true, intel), true)).toBe("https://intel.trycloudflare.com/ollama/api/chat");
    expect(shareUrl("http://127.0.0.1:11500/ollama/api/generate", link(true, intel), true)).toBe("https://intel.trycloudflare.com/ollama/api/generate");
  });
  it("leaves everything alone otherwise", () => {
    expect(shareUrl("http://127.0.0.1:11500/ollama/api/chat", link(true, intel), false)).toBeNull();
    expect(shareUrl("http://127.0.0.1:11500/ollama/api/chat", link(false, intel), true)).toBeNull();
    expect(shareUrl("http://127.0.0.1:11500/ollama/api/chat", link(true, null), true)).toBeNull();
    expect(shareUrl("http://127.0.0.1:11500/ollama/api/tags", link(true, intel), true)).toBeNull();
    expect(shareUrl("http://127.0.0.1:11500/comfy/prompt", link(true, intel), true)).toBeNull();
  });
  it("counts nested renders", () => {
    setGpuBusy(true); setGpuBusy(true); setGpuBusy(false);
    expect(isGpuBusy()).toBe(true);
    setGpuBusy(false); setGpuBusy(false);
    expect(isGpuBusy()).toBe(false);
  });
});

describe("no machine is relied on", () => {
  it("retries AI calls on the other machine when the one in use is off", async () => {
    const { failoverUrl } = await import("@/lib/drive-link");
    const l = { mode: "remote" as const, base: "https://pocket.trycloudflare.com", helper: { id: "intel" as const, base: "http://127.0.0.1:11500", remote: false } };
    expect(failoverUrl("https://pocket.trycloudflare.com/ollama/api/chat", l)).toEqual({ url: "http://127.0.0.1:11500/ollama/api/chat", remote: false });
    expect(failoverUrl("https://pocket.trycloudflare.com/comfy/prompt", l)).toBeNull();
    expect(failoverUrl("https://pocket.trycloudflare.com/ollama/api/chat", { ...l, helper: null })).toBeNull();
  });

  it("asks the other machine for a model it has (the song writer on the Intel PC)", async () => {
    const { swapModel } = await import("@/lib/drive-link");
    const intel = ["qwen2.5:7b", "qwen2.5:3b", "llama3.2:3b", "nomic-embed-text:latest"];
    expect(swapModel("qwen2.5:14b", intel)).toBe("qwen2.5:7b"); // same family, biggest it has
    expect(swapModel("qwen2.5:7b", intel)).toBe("qwen2.5:7b"); // already there: unchanged
    expect(swapModel("dolphin3", ["dolphin3:latest"])).toBe("dolphin3:latest");
    expect(swapModel("mistral-nemo:12b", ["llama3.2:3b", "nomic-embed-text"])).toBe("llama3.2:3b"); // never an embeddings model
    expect(swapModel("qwen2.5:14b", ["nomic-embed-text"])).toBeNull();
    // On the Intel (4B at most): the small one of the family, and a coder for a coder.
    expect(swapModel("qwen2.5:14b", intel, 4)).toBe("qwen2.5:3b");
    expect(swapModel("gpt-oss:20b", ["qwen2.5-coder:7b", "qwen2.5-coder:3b", "qwen3:4b"], 4)).toBe("qwen2.5-coder:3b");
  });

  it("writes the song with the answering computer's own model when the chosen one isn't there", async () => {
    const { streamOllamaAnyModel } = await import("@/lib/drive-link");
    const asked: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/tags")) return Response.json({ models: [{ name: "qwen2.5:7b" }, { name: "gpt-oss:20b" }] });
      const model = (JSON.parse(String(init?.body)) as { model: string }).model;
      asked.push(model);
      if (model === "qwen2.5:14b") return Response.json({ error: "model 'qwen2.5:14b' not found" }, { status: 404 });
      return new Response(JSON.stringify({ message: { content: "la la" }, done: true }) + "\n");
    }));
    const text = await streamOllamaAnyModel({ baseUrl: "http://pc/ollama", model: "qwen2.5:14b", messages: [], onToken: () => {} });
    expect(text).toBe("la la");
    expect(asked).toEqual(["qwen2.5:14b", "qwen2.5:7b"]);
    vi.unstubAllGlobals();
  });
});
