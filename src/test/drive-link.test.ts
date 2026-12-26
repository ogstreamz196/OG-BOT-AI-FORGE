import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sb = vi.hoisted(() => ({
  token: null as string | null,
  row: null as null | { url: string; updated_at: string },
  rows: null as null | { url: string; updated_at: string }[],
}));
vi.mock("@/lib/supabase", () => ({
  hasSupabase: true,
  supabase: {
    auth: {
      getSession: async () => ({ data: { session: sb.token ? { access_token: sb.token } : null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    from: () => ({
      select: async () => ({ data: sb.rows ?? (sb.row ? [sb.row] : []), error: null }),
    }),
    rpc: async () => ({ data: "k".repeat(64), error: null }),
  },
}));

import {
  isManagedUrl,
  resolveDrive,
  routesFor,
  installDriveFetch,
  LOCAL_DRIVE,
  moveNote,
} from "@/lib/drive-link";
import { connectors } from "@/lib/connectors";

const STATUS = {
  ok: true,
  version: "1",
  tier: "ultra",
  hardware: { gpu: "NVIDIA GeForce RTX 5080", vram_gb: 15.9, rtx5080: true, tier: "ultra" },
  services: { ollama: true, comfyui: false },
  online: true,
  public_url: "https://a-b.trycloudflare.com",
  registered: true,
};
const json = (b: unknown) =>
  new Response(JSON.stringify(b), { headers: { "Content-Type": "application/json" } });

beforeEach(() => {
  connectors._reset();
  sb.token = null;
  sb.row = null;
});
afterEach(() => vi.unstubAllGlobals());

describe("drive link", () => {
  it("routes through the drive server when it's found, else straight to local engines", () => {
    expect(routesFor({ mode: "local", base: LOCAL_DRIVE })).toEqual({
      ollama: `${LOCAL_DRIVE}/ollama`,
      comfyui: `${LOCAL_DRIVE}/comfy`,
    });
    expect(routesFor({ mode: "none", base: null }).ollama).toBe("http://127.0.0.1:11434");
  });
  it("only rewrites addresses it manages, never one you typed", () => {
    expect(isManagedUrl("http://127.0.0.1:11434")).toBe(true);
    expect(isManagedUrl("https://x-y.trycloudflare.com/ollama")).toBe(true);
    expect(isManagedUrl("http://192.168.1.20:11434")).toBe(false);
  });
  it("finds the drive on this computer and points Ollama/ComfyUI at it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) =>
        u.startsWith(LOCAL_DRIVE) ? json(STATUS) : Promise.reject(new TypeError("x")),
      ),
    );
    const l = await resolveDrive();
    expect(l.mode).toBe("local");
    expect(l.status?.hardware.rtx5080).toBe(true);
    expect(connectors.configOf("ollama")["baseUrl"]).toBe(`${LOCAL_DRIVE}/ollama`);
  });
  it("reaches the drive remotely with the D.EV token when it's elsewhere", async () => {
    sb.token = "tok";
    sb.row = { url: "https://a-b.trycloudflare.com", updated_at: new Date().toISOString() };
    const f = vi.fn(async (u: string, init?: RequestInit) => {
      if (
        u.startsWith("https://a-b.trycloudflare.com") &&
        (init?.headers as Record<string, string>)?.["Authorization"] === "Bearer tok"
      )
        return json(STATUS);
      throw new TypeError("unreachable");
    });
    vi.stubGlobal("fetch", f);
    const l = await resolveDrive();
    expect(l.mode).toBe("remote");
    expect(connectors.configOf("comfyui")["baseUrl"]).toBe("https://a-b.trycloudflare.com/comfy");
  });
  it("says when the drive is offline", async () => {
    sb.token = "tok";
    sb.row = {
      url: "https://gone.trycloudflare.com",
      updated_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("offline");
      }),
    );
    const l = await resolveDrive();
    expect(l.mode).toBe("none");
    expect(l.message).toMatch(/Intel PC and Pocket 4 both offline/);
    expect(l.machines?.[1]).toMatchObject({ id: "pocket", online: false });
    expect(l.machines?.[1]?.lastSeen).toBe(sb.row!.updated_at);
  });
  it("adds the D.EV token to every remote call", async () => {
    sb.token = "tok";
    sb.row = { url: "https://a-b.trycloudflare.com", updated_at: new Date().toISOString() };
    const seen: (string | null)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init?: RequestInit) => {
        if (u.startsWith(LOCAL_DRIVE) || u.startsWith("http://127.0.0.1"))
          throw new TypeError("not here");
        if (u.endsWith("/og/status")) return json(STATUS);
        seen.push(new Headers(init?.headers).get("Authorization"));
        return json({});
      }),
    );
    installDriveFetch();
    await resolveDrive();
    await window.fetch("https://a-b.trycloudflare.com/ollama/api/tags");
    expect(seen).toEqual(["Bearer tok"]);
  });
});

describe("pairing", () => {
  it("asks for Google sign-in instead of failing with a database error when there's no session", async () => {
    sb.token = null;
    const { driveLink } = await import("@/lib/drive-link");
    const r = await driveLink.pair();
    expect(r).toMatchObject({ ok: false, needsGoogle: true });
    sb.token = "tok";
    expect(await driveLink.pair()).toMatchObject({ ok: true });
  });
});

describe("engines switch on when the drive is found", () => {
  it("enables Ollama and ComfyUI for a remote drive so Build chat uses OG BOT, not the offline fallback", async () => {
    connectors._reset();
    connectors.toggle("ollama", false);
    sb.token = "tok";
    sb.row = { url: "https://a-b.trycloudflare.com", updated_at: new Date().toISOString() };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string) =>
        u.startsWith("https://a-b.trycloudflare.com")
          ? json(STATUS)
          : Promise.reject(new TypeError("x")),
      ),
    );
    await resolveDrive();
    expect(connectors.isEnabled("ollama")).toBe(true);
    expect(connectors.isEnabled("comfyui")).toBe(true);
  });
});

describe("three setups, each on its own", () => {
  it("tells the Intel PC and the Pocket 4 apart and shows the RTX 5080 dock", async () => {
    const { machinesFrom, pickBest, machineOf } = await import("@/lib/drive-link");
    expect(machineOf({ cpu: "Intel64 Family 6 Model 154, GenuineIntel" })).toBe("intel");
    expect(machineOf({ cpu: "AMD64 Family 26, AuthenticAMD" })).toBe("pocket");
    expect(machineOf({ cpu: "AMD64", machine: "intel" })).toBe("intel");
    const st = (machine: string, tier: "ultra" | "handheld") =>
      ({
        ...STATUS,
        tier,
        hardware: { ...STATUS.hardware, machine, tier, rtx5080: tier === "ultra" },
      }) as unknown as import("@/lib/drive-link").DriveStatus;
    const intel = {
      id: "intel" as const,
      base: "https://i.trycloudflare.com",
      status: st("intel", "handheld"),
      here: false,
    };
    const pocket = {
      id: "pocket" as const,
      base: "https://p.trycloudflare.com",
      status: st("pocket", "ultra"),
      here: false,
    };
    const m = machinesFrom([intel, pocket], []);
    expect(m.map((x) => [x.id, x.online, x.gpu])).toEqual([
      ["intel", true, false],
      ["pocket", true, true],
    ]);
    expect(pickBest([intel, pocket])?.id).toBe("pocket"); // GPU first when docked
    // Studio open on the Intel PC: the docked 5080 still wins, so it's beast mode there too.
    expect(pickBest([{ ...intel, here: true }, pocket])?.id).toBe("pocket");
    const { beastVerified } = await import("@/components/studio/BeastMode");
    expect(beastVerified({ mode: "remote", status: pocket.status })).toBe(true);
    const undocked = { ...pocket, status: st("pocket", "handheld") };
    expect(pickBest([intel, undocked])?.id).toBe("intel"); // else the always-on Intel PC
    // Undocked the Intel is in charge, also when the studio is open on the Pocket (the owner, 2026-12-26).
    expect(pickBest([intel, { ...undocked, here: true }])?.id).toBe("intel");
    expect(pickBest([{ ...undocked, here: true }])?.id).toBe("pocket"); // the Pocket when the Intel is off
    expect(machinesFrom([intel], [])[1]).toMatchObject({ online: false, gpu: false });
    // Offload order with the 5080 docked: GPU machine, then the Pocket 4, then the Intel PC.
    const { offloadOrder } = await import("@/lib/drive-link");
    expect(offloadOrder([{ ...intel, here: true }, pocket]).map((f) => f.id)).toEqual(["pocket", "intel"]);
    const gpuOnIntel = { ...intel, status: st("intel", "ultra") };
    expect(offloadOrder([undocked, gpuOnIntel]).map((f) => f.id)).toEqual(["intel", "pocket"]);
    expect(offloadOrder([{ ...undocked, here: true }, intel]).map((f) => f.id)).toEqual(["intel", "pocket"]);
  });
});

describe("moveNote (Pocket 4 moving to E:)", () => {
  const now = 1_000_000_000_000;
  const at = now / 1000;
  it("shows file and GB progress", () => {
    expect(
      moveNote({ stage: "copying models", at, done: 1, of: 97, mb: 2048, file_mb: 9216, mb_s: 2.5 }, now),
    ).toBe("Moving to E: · copying models, file 2 of 97 · 2.0 of 9.0 GB at 2.5 MB/s");
  });
  it("says when there's been no news", () => {
    expect(moveNote({ stage: "copying models", at: at - 5 * 3600, done: 1, of: 97 }, now)).toBe(
      "Moving to E: · copying models, file 2 of 97 · no news for 5 h",
    );
  });
  it("shows the fresh model downloads", () => {
    expect(moveNote({ stage: "downloading AI models", at, done: 2, of: 9, file: "phi4:14b" }, now)).toBe(
      "On E: · downloading AI models, 3 of 9 (phi4:14b)",
    );
  });
  it("failed, waiting and nothing", () => {
    expect(moveNote({ stage: "failed", at, error: "disk full" }, now)).toMatch(/stopped: disk full/);
    expect(moveNote({ stage: "waiting", at, error: "needs 90 GB" }, now)).toMatch(/waiting · needs 90 GB/);
    expect(moveNote(null, now)).toBeNull();
  });
});
