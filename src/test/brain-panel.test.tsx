import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Peer } from "@/lib/drive-link";

const h = vi.hoisted(() => ({ link: {} as Record<string, unknown>, queue: [] as object[], posts: [] as { url: string; body: Record<string, unknown> }[] }));
vi.mock("@/lib/drive-link", async (real) => ({
  ...(await real<object>()),
  useDriveLink: () => h.link,
  fetchFor: () => async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      h.posts.push({ url, body });
      return Response.json({ id: "j9", kind: "image", title: body["title"], state: "waiting", position: 1 });
    }
    return Response.json({ jobs: h.queue });
  },
}));
vi.mock("@/lib/cloud-ai", () => ({
  cloudStatus: async (peers: Peer[]) => peers.find((p) => p.status.cloud)?.status.cloud,
  askCloud: vi.fn(),
  cloudOn: (w: string) => localStorage.getItem(w) !== "off",
  setCloudOn: (w: string, on: boolean) => localStorage.setItem(w, on ? "on" : "off"),
}));
const { BrainPanel, cloudLine, workerLine } = await import("@/components/studio/Machines");
const { ImageGen } = await import("@/components/studio/ImageGen");
const { _resetChats } = await import("@/lib/chats");

const cloud = { claude: { ready: true, low: false, note: "" }, chatgpt: { ready: false, low: false, note: "" } };
const brain = { leader: "intel", me: "intel", leads: true, mode: "intel", since: 1, why: "The RTX 5080 isn't docked.", workers: [] };
const peers = [{ id: "intel", base: "https://intel", remote: true, status: { version: "1.10.0", tier: "handheld", hardware: { machine: "intel" }, brain, cloud } }];

beforeEach(() => {
  localStorage.clear();
  h.posts = [];
  h.queue = [{ id: "a", kind: "print", title: "car", state: "waiting" }, { id: "b", kind: "image", title: "fox", state: "waiting" }, { id: "c", kind: "image", title: "old", state: "done" }];
  h.link = { mode: "remote", base: "https://intel", status: peers[0]!.status, message: "", peers };
});
afterEach(() => {
  cleanup();
  _resetChats();
  vi.restoreAllMocks();
});

describe("Settings, Machines: who does what", () => {
  it("says who's in charge, what waits and how the two services stand", async () => {
    render(<BrainPanel />);
    await act(async () => {});
    expect(screen.getByText("Intel PC. The RTX 5080 isn't docked.")).toBeInTheDocument();
    expect(await screen.findByText(/^2\. They start when the RTX 5080 is docked\./)).toBeInTheDocument();
    expect(screen.getByText("Ready.")).toBeInTheDocument();
    expect(screen.getByText(/Needs sign-in/)).toBeInTheDocument();
    expect(screen.getByText(/Uses your existing plan. No extra cost./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: /Claude/ }));
    expect(screen.getByRole("switch", { name: /Claude/ })).not.toBeChecked();
    expect(localStorage.getItem("claude")).toBe("off");
  });
  it("words for the rest", () => {
    expect(cloudLine("claude", { planner: true })).toBe("Ready.");
    expect(cloudLine("claude", { planner: true, low: true })).toMatch(/^Allowance low/);
    expect(workerLine({ waiting: 1, doing: "title", done_today: 4 })).toBe("Now writing a title (1 waiting, 4 done today).");
    expect(workerLine(null)).toMatch(/next update/);
  });
});

describe("Image Studio with no card", () => {
  it("puts the picture in the job list", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    render(<ImageGen />);
    fireEvent.click(await screen.findByRole("button", { name: "Put it in the job list" }));
    expect(await screen.findByText(/It's in the job list. It starts when the RTX 5080 is docked/)).toBeInTheDocument();
    expect(h.posts[0]).toMatchObject({ url: "https://intel/og/queue", body: { kind: "image" } });
    // Nothing was picked, so it's the RTX 5080's best engine, never an SDXL graph without a model.
    expect(JSON.stringify(h.posts[0]!.body["graph"])).toContain("z_image_turbo");
    expect(screen.getByRole("list", { name: "Jobs waiting for the RTX 5080" })).toHaveTextContent("Waiting for the RTX 5080 (number 1 in line)");
  });
});
