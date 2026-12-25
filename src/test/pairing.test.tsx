import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { driveLink, pairThisComputer, visibilityProblem, type DriveStatus, type Peer } from "@/lib/drive-link";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const st = (o: Partial<DriveStatus> & { gpu?: boolean }): DriveStatus =>
  ({
    ok: true, version: "1.7.0", online: true, public_url: "https://x.trycloudflare.com", registered: true,
    services: { ollama: true, comfyui: false }, tier: o.gpu ? "ultra" : "handheld",
    hardware: { gpu: null, vram_gb: o.gpu ? 16 : 0, rtx5080: Boolean(o.gpu), tier: o.gpu ? "ultra" : "handheld" },
    ...o,
  }) as DriveStatus;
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

describe("kit updates itself", () => {
  it("shows each machine's kit and offers Update now", async () => {
    const p: Peer = { id: "intel", base: "http://127.0.0.1:11500", remote: false, status: st({ version: "1.8.0", kit: { auto_update: true, latest: "1.9.0", checked_at: 1 } }) };
    const old: Peer = { id: "pocket", base: "https://p.trycloudflare.com", remote: true, status: st({ version: "1.7.0" }) };
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: p.base, status: p.status, message: "", peers: [p, old] });
    const calls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(u)}`);
      return new Response(JSON.stringify({ ok: true, updated: true, latest: "1.9.0" }));
    });
    const { KitUpdates } = await import("@/components/studio/Machines");
    render(<KitUpdates />);
    expect(screen.getByText(/Kit \d+\.\d+\.\d+ found: updating itself/)).toBeInTheDocument();
    expect(screen.getByText(/one last time/)).toBeInTheDocument();
    await act(async () => {
      screen.getByRole("button", { name: "Update now" }).click();
    });
    expect(calls).toContain("POST http://127.0.0.1:11500/og/update");
    expect(await screen.findByText(/Updating to 1.9.0/)).toBeInTheDocument();
  });

  it("shows Updated, not Update now, when a machine already has the newest kit", async () => {
    const { version } = (await import("../../scripts/kit-version.json")).default as { version: string };
    const p: Peer = { id: "intel", base: "http://127.0.0.1:11500", remote: false, status: st({ version, kit: { auto_update: true, latest: version, checked_at: 1 } }) };
    const unchecked: Peer = { id: "pocket", base: "https://p.trycloudflare.com", remote: true, status: st({ version, kit: { auto_update: true, latest: null, checked_at: null } }) };
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: p.base, status: p.status, message: "", peers: [p, unchecked] });
    const { KitUpdates } = await import("@/components/studio/Machines");
    render(<KitUpdates />);
    expect(screen.getAllByText("✓ Updated")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Update now" })).not.toBeInTheDocument();
  });
});

describe("OG BOT on your PCs", () => {
  it("shows the signal engine and copy bot on the Intel and turns the copy bot on remotely", async () => {
    const off = { supported: true, engine: { installed: true, running: true, keep_on: true }, copier: { installed: true, running: false, keep_on: false } };
    const p: Peer = { id: "intel", base: "https://i.trycloudflare.com", remote: true, status: st({ version: "1.8.7", apps: off }) };
    const pocket: Peer = { id: "pocket", base: "http://127.0.0.1:11500", remote: false, status: st({ version: "1.8.7", apps: { ...off, engine: { installed: false, running: false, keep_on: true }, copier: { installed: false, running: false, keep_on: true } } }) };
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: pocket.base, status: pocket.status, message: "", peers: [pocket, p] });
    const posts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      if (init?.method === "POST") {
        posts.push(`${String(u)} ${String(init.body)}`);
        return new Response(JSON.stringify({ ok: true, apps: { ...off, copier: { installed: true, running: false, keep_on: true } } }));
      }
      return new Response(JSON.stringify(String(u).includes("i.trycloudflare") ? off : pocket.status.apps));
    });
    const { OgBotAppsPanel } = await import("@/components/studio/Machines");
    render(<OgBotAppsPanel />);
    expect(screen.getByText(/OG SIGNAL ENGINE · Intel PC/)).toBeInTheDocument();
    expect(screen.getByText(/Copy bot \(OG SIGNAL BOT\) · Intel PC/)).toBeInTheDocument();
    expect(screen.queryByText(/Pocket 4/)).not.toBeInTheDocument(); // nothing installed there
    await act(async () => {
      screen.getByRole("button", { name: "Turn on" }).click();
    });
    expect(posts[0]).toBe('https://i.trycloudflare.com/og/apps {"app":"copier","action":"start"}');
    expect(await screen.findByText(/On its way/)).toBeInTheDocument();
  });

  it("says when Windows won't let the Forge restart the signal engine, and never promises it will", async () => {
    const { appStateText } = await import("@/components/studio/Machines");
    expect(appStateText({ running: true, keep_on: true, needs_permission: true })).toBe("running · the Forge needs permission to restart it");
    expect(appStateText({ running: false, keep_on: true, needs_permission: true })).toBe("off · the Forge needs permission to start it");
    expect(appStateText({ running: true, keep_on: true, needs_permission: false })).toBe("running · kept on");
    expect(appStateText({ running: false, keep_on: true })).toBe("off · turning back on by itself"); // older kits
    expect(appStateText({ running: false, keep_on: false })).toBe("off");
  });
});

describe("OG BOT self-repair key box", () => {
  it("sends the pasted key to each PC over its encrypted link, never the home Wi-Fi relay, and clears the box", async () => {
    const repair = { git: true, bun: true, token: false, clone: false };
    const intel: Peer = { id: "intel", base: "http://127.0.0.1:11500/lan/intel", remote: false, lan: true, status: st({ version: "1.9.39", public_url: "https://i.trycloudflare.com", self_repair: repair }) };
    const pocket: Peer = { id: "pocket", base: "http://127.0.0.1:11500", remote: false, status: st({ version: "1.9.39", self_repair: { ...repair, token: true } }) };
    vi.spyOn(driveLink, "get").mockReturnValue({ mode: "local", base: pocket.base, status: pocket.status, message: "", peers: [pocket, intel] });
    const posts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (u, init) => {
      if (init?.method === "POST") posts.push(String(u));
      return new Response(JSON.stringify({ ok: true, saved: true, checked: true }));
    });
    const { SelfRepairKey } = await import("@/components/studio/Machines");
    render(<SelfRepairKey />);
    expect(screen.getByText(/Has a key/)).toBeInTheDocument();
    expect(screen.getByText(/No key yet/)).toBeInTheDocument();
    const box = screen.getByLabelText("GitHub token") as HTMLInputElement;
    expect(box.type).toBe("password");
    await act(async () => {
      const { fireEvent } = await import("@testing-library/react");
      fireEvent.change(box, { target: { value: " github_pat_abc " } });
      fireEvent.submit(box.form!);
    });
    expect(posts.sort()).toEqual(["http://127.0.0.1:11500/og/repair/key", "https://i.trycloudflare.com/og/repair/key"]);
    expect(await screen.findAllByText(/Saved\. OG BOT can now take its tasks/)).toHaveLength(2);
    expect(box.value).toBe("");
  });
});
