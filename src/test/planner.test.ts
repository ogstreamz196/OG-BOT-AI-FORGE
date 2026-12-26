import { describe, expect, it } from "vitest";
import { askPlan, machineNotes, planIdea, readPlan, plannerPeer, planLine, type Plan } from "@/lib/planner";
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

describe("ChatGPT plans when Claude can't", () => {
  const plan = { studio: "build", prompt: "A coffee shop site", model: "made-up:7b", machine: "mars", steps: ["one", 2], why: "It's a site" };
  it("checks the plan against what's really there", () => {
    expect(readPlan(`Sure:\n${JSON.stringify(plan)}`, [], ["qwen2.5-coder:14b"])).toEqual({ studio: "build", prompt: "A coffee shop site", model: null, machine: null, steps: ["one"], why: "It's a site" });
    expect(readPlan("no idea", [], [])).toBeNull();
    expect(readPlan('{"studio":"bank","prompt":"x"}', [], [])).toBeNull();
  });
  it("tries the next service and says who planned it", async () => {
    const asked: string[] = [];
    const ask = async (who: "claude" | "chatgpt", o: { prompt: string }) => {
      asked.push(who);
      if (who === "claude") throw new Error("Allowance used up");
      expect(o.prompt).not.toContain("192.168.1.20");
      return { text: JSON.stringify(plan), who, ms: 5 };
    };
    const got = await planIdea({ routes: [{ who: "claude", via: "ask" }, { who: "chatgpt", via: "ask" }], peer: null, idea: "coffee site, see http://192.168.1.20:3000", peers: [], models: [], ask });
    expect([got.who, got.plan.studio, asked]).toEqual(["chatgpt", "build", ["claude", "chatgpt"]]);
    await expect(planIdea({ routes: [{ who: "claude", via: "ask" }], peer: null, idea: "x", peers: [], models: [], ask })).rejects.toThrow(/used up/);
  });
});
