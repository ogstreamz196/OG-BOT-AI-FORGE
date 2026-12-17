import { afterEach, describe, expect, it } from "vitest";
import { overAutoCap, pickModel, pickRouter, setAutoCap } from "@/lib/orchestrator";
import { engineLine } from "@/components/studio/Machines";

describe("smooth models on the Intel (no GPU, 8 threads)", () => {
  afterEach(() => setAutoCap(undefined));
  const all = ["qwen2.5:14b", "qwen2.5:7b", "qwen2.5-coder:3b", "qwen3:4b", "llama3.2:3b", "qwen2.5:1.5b"];

  it("caps picks at 4B when the machine says so", () => {
    setAutoCap(4);
    expect(overAutoCap("qwen2.5:7b")).toBe(true);
    expect(overAutoCap("qwen3:4b")).toBe(false);
    expect(pickModel("code", all)).toBe("qwen2.5-coder:3b");
    const chat = pickModel("chat", all)!;
    expect(overAutoCap(chat)).toBe(false);
    expect(overAutoCap(pickRouter(all)!)).toBe(false);
  });

  it("still answers with bigger models while the smooth ones download", () => {
    setAutoCap(4);
    expect(pickModel("chat", ["qwen2.5:7b"])).toBe("qwen2.5:7b");
  });

  it("goes back to the normal limit with no cap", () => {
    setAutoCap(undefined);
    expect(overAutoCap("qwen2.5:7b")).toBe(false);
  });
});

describe("signal engine line", () => {
  it("says it is sharing the Forge's AI", () => {
    const now = Date.parse("2026-12-17T06:00:30Z");
    const line = engineLine(
      { version: "2.1.0", paused: false, at: "2026-12-17T06:00:00Z", ai: { model: "qwen2.5:1.5b", ms: 2400, source: "forge" } },
      now,
    );
    expect(line).toBe("v2.1.0 · scanning · sharing the Forge's AI (qwen2.5:1.5b, 2.4s) · seen just now");
  });
  it("says when it has no AI yet", () => {
    expect(engineLine({ paused: true })).toBe("paused · no local AI yet");
  });
});
