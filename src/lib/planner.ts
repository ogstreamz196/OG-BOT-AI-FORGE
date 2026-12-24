/**
 * Claude plans a Create idea (kit 1.9.32; the owner, 2026-12-24: "This screen should be claude included to decide how
 * best to handle prompt with modal selection"). The Intel's drive server runs Claude Code with no tools (og_plan.py);
 * Claude only decides the studio, model, machine and a sharper prompt. The local models still do all the work.
 */
import { MACHINE_LABEL, type Peer } from "./drive-link";

export type PlanStudio = "image" | "song" | "video" | "build" | "print";
export type Plan = { studio: PlanStudio; prompt: string; model: string | null; machine: "intel" | "pocket" | null; steps: string[]; why: string };

export const STUDIO_LABEL: Record<PlanStudio, string> = { image: "Image studio", song: "Song studio", video: "Music video studio", build: "Build", print: "Print 3D" };
const PLAN_KEY = "og-claude-plans";

/** The computer that can ask Claude (Forge on, Claude set up), or null. */
export function plannerPeer(peers: Peer[] | undefined): Peer | null {
  return (peers ?? []).find((p) => p.status.planner && !p.status.forge_off) ?? null;
}

/** What each machine can do right now, in a line Claude reads. Pure + tested. */
export function machineNotes(peers: Peer[] | undefined): { id: string; note: string }[] {
  return (peers ?? []).map((p) => {
    const s = p.status;
    const bits = [
      s.forge_off ? "in game mode (no AI work)" : s.tier === "ultra" ? "RTX 5080 docked (16 GB): images, video, 3D and models up to about 20B" : "no graphics card: small models (up to 4B) only",
      s.services?.ollama ? "language models running" : "language models off",
      s.services?.comfyui ? "ComfyUI running" : "ComfyUI off",
    ];
    return { id: p.id, note: `${MACHINE_LABEL[p.id]}: ${bits.join(", ")}` };
  });
}

export function plansOn(): boolean {
  try {
    return localStorage.getItem(PLAN_KEY) !== "off";
  } catch {
    return true;
  }
}
export function setPlansOn(on: boolean) {
  try {
    localStorage.setItem(PLAN_KEY, on ? "on" : "off");
  } catch {
    // storage is off: it's on again next time
  }
}

export async function askPlan(base: string, idea: string, peers: Peer[] | undefined, models: string[], signal?: AbortSignal, fetchFn: typeof fetch = fetch): Promise<Plan> {
  const r = await fetchFn(`${base}/og/plan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idea, machines: machineNotes(peers), models }),
    signal: signal ?? AbortSignal.timeout(150_000),
  });
  const d = (await r.json().catch(() => ({}))) as { plan?: Plan; error?: string };
  if (!r.ok || !d.plan) throw new Error(d.error || "Claude couldn't plan it right now. OG BOT will handle it.");
  return d.plan;
}

/** One line for the plan card. Pure + tested. */
export function planLine(p: Plan): string {
  const where = p.machine ? ` on the ${MACHINE_LABEL[p.machine]}` : "";
  const model = p.model ? ` with ${p.model}` : "";
  return `${STUDIO_LABEL[p.studio]}${where}${model}`;
}
