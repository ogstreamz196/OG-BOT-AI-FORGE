import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { driveLink, pairThisComputer, splitUrl, visibilityProblem, type DriveStatus, type Peer } from "@/lib/drive-link";
import { splitPlan } from "@/components/studio/SplitModel";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const st = (o: Partial<DriveStatus> & { gpu?: boolean; lan?: string; split?: DriveStatus["split"] }): DriveStatus =>
  ({
    ok: true, version: "1.7.0", online: true, public_url: "https://x.trycloudflare.com", registered: true,
    services: { ollama: true, comfyui: false }, tier: o.gpu ? "ultra" : "handheld",
    hardware: { gpu: null, vram_gb: o.gpu ? 16 : 0, rtx5080: Boolean(o.gpu), tier: o.gpu ? "ultra" : "handheld", lan_ip: o.lan ?? null },
    ...o,
  }) as DriveStatus;
const off = { role: null, phase: "off", model: null, error: null, helpers: [] } as const;
const pocket: Peer = { id: "pocket", base: "http://127.0.0.1:11500", remote: false, status: st({ gpu: true, lan: "192.168.1.10", split: { ...off, helpers: [] } }) };
const intel: Peer = { id: "intel", base: "https://intel.trycloudflare.com", remote: true, status: st({ lan: "192.168.1.20", split: { ...off, helpers: [] } }) };

describe("split model", () => {
  it("the RTX 5080 machine holds it, the other lends RAM", () => {
    const p = splitPlan({ peers: [intel, pocket] });
    expect("main" in p && p.main.id).toBe("pocket");
    expect("helper" in p && p.helper.id).toBe("intel");
    expect("problem" in splitPlan({ peers: [pocket] })).toBe(true);
    expect("problem" in splitPlan({ peers: [intel] })).toBe(true);
  });
  it("sends chat to the split model only when it runs and is switched on", () => {
    const running = { ...pocket, status: st({ gpu: true, split: { role: "main", phase: "running", model: "qwen2.5-coder:32b", error: null, helpers: [] } }) };
    const l = { mode: "remote" as const, base: "https://intel.trycloudflare.com", peers: [intel, running] };
    expect(splitUrl("https://intel.trycloudflare.com/ollama/api/chat", l, true)).toEqual({ url: "http://127.0.0.1:11500/split/api/chat", remote: false });
    expect(splitUrl("https://intel.trycloudflare.com/ollama/api/chat", l, false)).toBeNull();
    expect(splitUrl("https://intel.trycloudflare.com/ollama/api/tags", l, true)).toBeNull();
    expect(splitUrl("https://intel.trycloudflare.com/ollama/api/chat", { ...l, peers: [intel, pocket] }, true)).toBeNull();
  });
});

describe("machines seeing each other", () => {
  it("explains why a machine is invisible", () => {
    expect(visibilityProblem(st({}))).toBeNull();
    expect(visibilityProblem(st({ registered: false, remote_note: "key_rejected" }))).toMatch(/replaced/);
    expect(visibilityProblem(st({ registered: false, remote_note: "not_paired" }))).toMatch(/isn't paired/);
    expect(visibilityProblem(st({ registered: false }))).toMatch(/1-click setup/);
  });
  it("pairs this computer with its own key in one click", async () => {
    vi.spyOn(driveLink, "pair").mockResolvedValue({ ok: true, key: "k".repeat(64) });
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(u)} ${String(init?.body ?? "")}`);
      return new Response("{}");
    });
    const r = await pairThisComputer("intel");
    expect(driveLink.pair).toHaveBeenCalledWith("intel");
    expect(r.ok).toBe(true);
    expect(calls[0]).toMatch(/^POST http:\/\/127\.0\.0\.1:11500\/og\/pair .*"drive_key":"kkk/);
  });
});

describe("split panel", () => {
  it("says what's missing", async () => {
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: pocket.base, status: pocket.status, message: "", peers: [pocket] });
    const { SplitModel } = await import("@/components/studio/SplitModel");
    render(<SplitModel />);
    await act(async () => {});
    expect(screen.getByText(/Turn on the Intel PC too/)).toBeInTheDocument();
  });
});

describe("1-click pair in Setup", () => {
  const status = (o: Partial<DriveStatus>) => st({ ...o });
  it("detects this computer and pairs it with one click", async () => {
    const here: Peer = { id: "intel", base: "http://127.0.0.1:11500", remote: false, status: status({ registered: false, remote_note: "key_rejected", hardware: { gpu: null, vram_gb: 0, rtx5080: false, tier: "handheld", ram_gb: 32 } as DriveStatus["hardware"] }) };
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: here.base, status: here.status, message: "", peers: [here] });
    vi.spyOn(driveLink, "pair").mockResolvedValue({ ok: true, key: "f".repeat(64) });
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(u)}`);
      return new Response("{}");
    });
    const { OneClickPair } = await import("@/components/studio/SetupGuide");
    render(<OneClickPair />);
    expect(screen.getByText("Intel PC")).toBeInTheDocument();
    expect(screen.getByText(/replaced/)).toBeInTheDocument();
    // Detected and not paired: it pairs by itself, no click needed.
    await act(async () => {});
    expect(driveLink.pair).toHaveBeenCalledWith("intel");
    expect(calls).toContain("POST http://127.0.0.1:11500/og/pair");
    expect(await screen.findByText(/Intel PC paired/)).toBeInTheDocument();
  });
  it("old kit: asks to update first", async () => {
    const here: Peer = { id: "pocket", base: "http://127.0.0.1:11500", remote: false, status: status({ registered: false }) };
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: here.base, status: here.status, message: "", peers: [here] });
    const { OneClickPair } = await import("@/components/studio/SetupGuide");
    render(<OneClickPair />);
    expect(screen.getByText(/Do Step 1 on this computer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Go to Step 1/ })).toBeInTheDocument();
    expect(screen.queryByText(/Download 1-click setup/i)).not.toBeInTheDocument();
  });
});
