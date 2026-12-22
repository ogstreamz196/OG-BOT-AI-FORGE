import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  link: { mode: "local", base: "http://pocket", status: null, message: "", peers: [] as unknown[] },
  calls: [] as { p: string; path: string; body: unknown }[],
  books: {} as Record<string, unknown>,
}));
vi.mock("@/lib/drive-link", async (orig) => ({
  ...(await orig<typeof import("@/lib/drive-link")>()),
  driveLink: { get: () => h.link, subscribe: () => () => {} },
  useDriveLink: () => h.link,
  peerFetch: async (p: { id: string }, path: string, init?: RequestInit) => {
    h.calls.push({ p: p.id, path, body: init?.body ? JSON.parse(String(init.body)) : null });
    return h.books[p.id] ? new Response(JSON.stringify(path === "/og/jobs" ? (init?.body ? { state: "stopped" } : h.books[p.id]) : { name: "cafe", files: { "index.html": "<h1>Cafe</h1>" } })) : Promise.reject(new Error("off"));
  },
}));

import { leadJob, mergeJobs, refreshJobs, type Job } from "@/lib/jobs";
import { JobHistory, when } from "@/components/studio/JobHistory";
import { workspace } from "@/lib/workspace";

const job = (id: string, more: Partial<Job> = {}): Job => ({
  id, kind: "image", title: id, machine: "pocket", state: "done", step: "", error: "", created: 1, updated: 1, files: [], meta: {}, print: "", styled: "", total: 1, finished: 1, ...more,
});
const view = (machine: "pocket" | "intel", items: Job[], removed: string[] = []) => ({ machine, items, removed });

describe("one list from both computers", () => {
  it("believes a computer about its own jobs, and the copy when it's off", () => {
    const own = job("a", { state: "done", updated: 5 });
    const copy = job("a", { state: "running", updated: 9 });
    expect(mergeJobs([view("pocket", [own]), view("intel", [copy])], [])).toEqual([own]);
    expect(mergeJobs([view("intel", [copy])], [own])).toEqual([copy]);
    expect(mergeJobs([view("intel", [{ ...copy, updated: 2 }])], [own])).toEqual([own]);
    expect(mergeJobs([], [own])).toEqual([own]);
  });
  it("drops what was removed or has aged out, newest first", () => {
    const list = [job("a", { created: 1 }), job("b", { created: 3 }), job("c", { created: 2 })];
    expect(mergeJobs([view("pocket", list, []), view("intel", [], ["c"])], [job("old")]).map((j) => j.id)).toEqual(["b", "a"]);
  });
  it("says when in plain words", () => {
    expect([10, 5 * 60, 3 * 3600].map((s) => when(0, s * 1000))).toEqual(["Just now", "5 min ago", "3 h ago"]);
  });
});

describe("a project from another device", () => {
  it("never overwrites one that's here", () => {
    workspace._reset();
    expect(workspace.adopt("cafe", { "index.html": "one" })).toBe("cafe");
    expect(workspace.adopt("cafe", { "index.html": "one" })).toBe("cafe");
    expect(workspace.adopt("cafe", { "index.html": "two" })).toBe("cafe-2");
    workspace.open("cafe");
    expect(workspace.get().files["index.html"]).toBe("one");
  });
});

describe("a job led by the studio", () => {
  it("reports its steps, not every second, and stops when another device says so", async () => {
    const sent: { job: { state?: string; step: string } }[] = [];
    let state = "running";
    vi.stubGlobal("fetch", async (_: string, i: RequestInit) => (sent.push(JSON.parse(String(i.body))), new Response(JSON.stringify({ state }))));
    const stop = vi.fn();
    const l = leadJob("http://x", { kind: "print", title: "t" }, stop);
    await l.ready;
    l.step("Building · 1 s");
    l.step("Building · 2 s");
    l.step("Try 2 of 3 · Building · 3 s");
    expect(sent.length).toBe(3);
    state = "stopped";
    l.step("Checking");
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
    l.close("done");
    await waitFor(() => expect(sent.at(-1)!.job.state).toBe("done"));
    vi.unstubAllGlobals();
  });
});

describe("Job history screen", () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    h.calls.length = 0;
    h.link.peers = [{ id: "pocket", base: "http://pocket", remote: false }, { id: "intel", base: "http://intel", remote: true }];
    h.books = {
      pocket: view("pocket", [job("r", { title: "A running render", state: "running", step: "Step 3 of 9", created: 3 }), job("s", { title: "A cafe site", kind: "build", meta: { reply: "Made it" }, created: 2 })]),
      intel: view("intel", [job("f", { title: "A failed one", machine: "intel", state: "failed", error: "Out of memory", created: 1 })]),
    };
  });
  it("shows both computers, stops, filters and opens a site on this device", async () => {
    await act(() => refreshJobs());
    render(<JobHistory />);
    expect(screen.getByText("A running render")).toBeTruthy();
    expect(screen.getByText("Step 3 of 9")).toBeTruthy();
    expect(screen.getByText("Out of memory")).toBeTruthy();
    fireEvent.click(screen.getByText("Stop"));
    await waitFor(() => expect(h.calls).toContainEqual({ p: "pocket", path: "/og/jobs", body: { stop: "r" } }));
    fireEvent.click(screen.getByText("Open in Build"));
    await waitFor(() => expect(workspace.get().files["index.html"]).toBe("<h1>Cafe</h1>"));
    fireEvent.click(screen.getByText("Pictures"));
    expect(screen.queryByText("A cafe site")).toBeNull();
  });
  it("never lets a late answer bring back an older list", async () => {
    await act(() => refreshJobs());
    render(<JobHistory />);
    const old = refreshJobs(); // asked first, but its answer is read after the newer one
    h.books = { pocket: view("pocket", [], ["r", "s"]), intel: view("intel", [], ["f"]) };
    await act(async () => void (await Promise.all([refreshJobs(), old])));
    await waitFor(() => expect(screen.queryByText("A running render")).toBeNull());
  });
  it("keeps the list, honestly, when a computer is off", async () => {
    await act(() => refreshJobs());
    h.link.peers = [];
    await act(() => refreshJobs());
    render(<JobHistory />);
    expect(screen.getByText(/as this device last saw it/)).toBeTruthy();
    expect(screen.getByText(/was running when the/)).toBeTruthy();
    expect(screen.queryByText("Stop")).toBeNull();
  });
});
