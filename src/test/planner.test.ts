import { describe, expect, it } from "vitest";
import { askPlan, machineNotes, plannerPeer, planLine, type Plan } from "@/lib/planner";
import type { Peer } from "@/lib/drive-link";

const peer = (id: "intel" | "pocket", status: Record<string, unknown>): Peer =>
  ({ id, base: `https://${id}`, remote: true, status: { tier: "handheld", services: { ollama: true, comfyui: false }, ...status } }) as unknown as Peer;

describe("Claude plans Create ideas (the owner, 2026-12-24)", () => {
  it("asks only a computer with Claude set up and the Forge on", () => {
    expect(plannerPeer([peer("pocket", { tier: "ultra" }), peer("intel", { planner: true })])?.id).toBe("intel");
    expect(plannerPeer([peer("intel", { planner: true, forge_off: true })])).toBeNull();
    expect(plannerPeer(undefined)).toBeNull();
  });
  it("tells Claude what each machine can do", () => {
    const [pocket, intel] = machineNotes([peer("pocket", { tier: "ultra", services: { ollama: true, comfyui: true } }), peer("intel", {})]);
    expect(pocket).toEqual({ id: "pocket", note: expect.stringContaining("RTX 5080 docked") });
    expect(pocket!.note).toContain("ComfyUI running");
    expect(intel!.note).toContain("small models (up to 4B) only");
  });
  it("sends the idea and reads the plan", async () => {
    const plan: Plan = { studio: "build", prompt: "A coffee site", model: "qwen2.5-coder:14b", machine: "pocket", steps: [], why: "" };
    let sent: Record<string, unknown> = {};
    const fetchFn = (async (_u: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ plan }), { status: 200 });
    }) as typeof fetch;
    expect(await askPlan("https://intel", "coffee site", [], ["qwen2.5-coder:14b"], undefined, fetchFn)).toEqual(plan);
    expect(sent).toMatchObject({ idea: "coffee site", models: ["qwen2.5-coder:14b"] });
    expect(planLine(plan)).toBe("Build on the Pocket 4 with qwen2.5-coder:14b");
    const fail = (async () => new Response(JSON.stringify({ error: "Claude took too long. OG BOT will handle it instead." }), { status: 504 })) as typeof fetch;
    await expect(askPlan("https://intel", "x", [], [], undefined, fail)).rejects.toThrow(/took too long/);
  });
});
