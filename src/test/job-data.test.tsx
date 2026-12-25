// Forge #52: odd job data from an older, newer or broken kit never crashes Create or Job History. Synthetic only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({
  link: { mode: "local", base: "http://pocket", status: null, message: "", peers: [] as unknown[] },
  books: {} as Record<string, unknown>,
}));
vi.mock("@/lib/drive-link", async (orig) => ({
  ...(await orig<typeof import("@/lib/drive-link")>()),
  driveLink: { get: () => h.link, subscribe: () => () => {} },
  useDriveLink: () => h.link,
  peerFetch: async (p: { id: string }) => (h.books[p.id] !== undefined ? new Response(JSON.stringify(h.books[p.id])) : Promise.reject(new Error("off"))),
}));

import { cleanJob, cleanJobs, cleanMeta, refreshJobs } from "@/lib/jobs";
import { JobHistory, RecentJobs } from "@/components/studio/JobHistory";

const row = (more: Record<string, unknown> = {}) => ({
  id: "job-aaaa", kind: "image", title: "A fox", machine: "pocket", state: "done", step: "", error: "", created: 2, updated: 2,
  files: [], meta: {}, print: "", styled: "", total: 1, finished: 1, ...more,
});

describe("checking job rows", () => {
  it("shows a state from a newer kit as unknown, never as running or done", () => {
    expect(cleanJob(row({ state: "queued" }))?.state).toBe("unknown");
    expect(cleanJob(row({ state: 7 }))?.state).toBe("unknown");
    expect(cleanJob(row({ kind: "hologram" }))?.kind).toBe("other");
  });
  it("fills in what an older kit left out", () => {
    const j = cleanJob({ id: "run-p1", machine: "intel", state: "running" })!;
    expect(j).toMatchObject({ title: "Job", kind: "other", files: [], meta: {}, total: 1, finished: 0, print: "" });
  });
  it("drops broken rows and keeps the good ones", () => {
    const list = cleanJobs([row(), null, "x", { id: "../../x", machine: "pocket" }, row({ id: "job-bbbb", machine: "server-9" }),
      row({ id: "job-cccc", files: [{ filename: 3 }, { filename: "a.png", subfolder: "", type: "output" }], meta: [1] })]);
    expect(list.map((j) => j.id)).toEqual(["job-aaaa", "job-cccc"]);
    expect(list[1]!.files).toEqual([{ filename: "a.png", subfolder: "", type: "output" }]);
    expect(list[1]!.meta).toEqual({});
    expect(cleanJobs({ items: [] })).toEqual([]);
  });
});

describe("checking job meta (Forge #55)", () => {
  it("keeps good fields and drops wrong types", () => {
    const thumb = "data:image/jpeg;base64,AAAA";
    expect(cleanMeta({ reply: "Made it", height_mm: 120, printer: "h3c", chat: "chat-1", project: "cafe", thumb })).toEqual(
      { reply: "Made it", height_mm: 120, printer: "h3c", chat: "chat-1", project: "cafe", thumb });
    expect(cleanMeta({ reply: { text: "x" }, height_mm: "tall", printer: "laser-9000", chat: 5, project: [], thumb: "http://x/y.png" })).toEqual({});
    expect(cleanMeta({ height_mm: -3, reply: "" })).toEqual({});
    expect(cleanMeta("x")).toEqual({});
    expect(cleanMeta({ reply: "a".repeat(5000) }).reply).toHaveLength(2000);
  });
});

describe("Job History and Create with odd data", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    h.link.peers = [{ id: "pocket", base: "http://pocket", remote: false }];
  });
  it("survives a corrupt copy kept in this browser", async () => {
    localStorage.setItem("og-jobs-v1", JSON.stringify([{ id: 1 }, row({ title: "Kept here", state: "mystery" })]));
    h.books = {};
    render(<JobHistory />);
    await act(async () => {});
    expect(screen.getByText("Kept here")).toBeTruthy(); // the good row from this browser's copy, read on first open
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
    });
  it("renders a job whose reply is an object, and a good reply next to it", async () => {
    h.books = { pocket: { machine: "pocket", removed: [], items: [
      row({ id: "job-bad1", kind: "build", title: "Odd reply", meta: { reply: { text: "boom" }, chat: { x: 1 } } }),
      row({ id: "job-good", kind: "build", title: "Good reply", meta: { reply: "Made the cafe site" } }),
    ] } };
    await act(() => refreshJobs());
    render(<JobHistory />);
    expect(screen.getByText("Odd reply")).toBeTruthy();
    expect(screen.getByText("Made the cafe site")).toBeTruthy();
    cleanup();
    render(<RecentJobs />);
    expect(screen.getByText("Odd reply")).toBeTruthy();
  });
  it("renders a future state, a corrupt row and good rows without crashing", async () => {
    h.books = { pocket: { machine: "pocket", removed: [5, "x"], items: [row({ title: "Good one" }), row({ id: "job-new1", title: "From a newer kit", state: "queued" }), { broken: true }] } };
    await act(() => refreshJobs());
    render(<JobHistory />);
    expect(screen.getByText("Good one")).toBeTruthy();
    expect(screen.getByText("From a newer kit")).toBeTruthy();
    expect(screen.getAllByText("Unknown").length).toBeGreaterThan(0);
    cleanup();
    render(<RecentJobs />);
    expect(screen.getByText("From a newer kit")).toBeTruthy();
  });
});
