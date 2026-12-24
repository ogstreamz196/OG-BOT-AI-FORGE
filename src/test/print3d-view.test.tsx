import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The owner, 2026-12-23: "I know beast mode is not connected but I should still be able to view". */
const h = vi.hoisted(() => ({
  link: { mode: "remote", base: "https://intel", status: { tier: "handheld", hardware: {} }, message: "", peers: [] as unknown[] } as Record<string, unknown>,
  listeners: new Set<() => void>(),
  calls: [] as string[],
  has: true,
}));
/** One flat triangle pair is enough to be a model here. */
const stl = () => {
  const b = new ArrayBuffer(84 + 50 * 4);
  const d = new DataView(b);
  d.setUint32(80, 4, true);
  const p = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
  [[0, 2, 1], [0, 1, 3], [1, 2, 3], [0, 3, 2]].forEach((f, i) => f.forEach((v, j) => p[v]!.forEach((x, k) => d.setFloat32(84 + i * 50 + 12 + j * 12 + k * 4, x, true))));
  return b;
};
const REPORT = { ok: true, reasons: [], notes: [], size_mm: [10, 10, 10], volume_cm3: 0.2 };

vi.mock("@/lib/drive-link", async (real) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (l: () => void) => (h.listeners.add(l), () => void h.listeners.delete(l));
  return {
    ...(await real<object>()),
    driveLink: { get: () => h.link, subscribe },
    useDriveLink: () => useSyncExternalStore(subscribe, () => h.link),
    peerFetch: async (p: { id: string }, path: string) => {
      h.calls.push(`${p.id} ${path}`);
      const ok = path.startsWith("/og/print/") && p.id === "pocket" && h.has;
      return { ok, status: ok ? 200 : 404, json: async () => ({ report: REPORT }), blob: async () => Object.assign(new Blob([stl()]), { arrayBuffer: async () => stl() }) };
    },
  };
});
vi.mock("@/components/studio/ModelView", () => ({ default: () => <div>3D view</div> }));

const { Print3D, lockNote } = await import("@/components/studio/Print3D");
const { newChat, _resetChats } = await import("@/lib/chats");

const pocket = (forge_off = false) => ({ id: "pocket", base: "https://pocket", remote: true, status: { forge_off } });
const intel = { id: "intel", base: "https://intel", remote: true, status: {} };
const link = (peers: unknown[]) => act(() => ((h.link = { ...h.link, peers }), h.listeners.forEach((l) => l())));
const photo = () => ({ canvas: document.createElement("canvas"), url: "data:image/jpeg;base64,AA", file: new Blob(["x"]) });

beforeEach(() => {
  cleanup();
  _resetChats();
  localStorage.clear();
  h.calls = [];
  h.has = true;
  h.link = { ...h.link, peers: [intel] };
});

describe("Print 3D without the RTX 5080", () => {
  it("shows the saved photos and words, with only the making switched off", () => {
    newChat("print3d", { photos: { front: photo() }, ask: "Remove everything around the object", height: "80" });
    render(<Print3D />);
    expect(screen.getByAltText("Front of the object")).toBeTruthy();
    expect(screen.getByDisplayValue("Remove everything around the object")).toBeTruthy();
    expect(screen.getByDisplayValue("80")).toBeTruthy();
    expect(screen.getByText("Your saved work is all here to look at")).toBeTruthy();
    expect((screen.getByText("Make it on my GPU (testing)").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText("Make it with Meshy").closest("button") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("One-time setup")).toBeNull();
  });

  it("opens the finished model from the Pocket in game mode, and by itself once the Pocket is on", async () => {
    newChat("print3d", { photos: { front: photo() }, want: { id: "abc" } });
    render(<Print3D />);
    expect(await screen.findByText(/The finished 3D model is on the Pocket 4/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Opening your model")).toBeNull());
    link([intel, pocket(true)]);
    expect(await screen.findByText("Ready to print")).toBeTruthy();
    expect(await screen.findByText("3D view")).toBeTruthy();
    expect(screen.getByText(/in game mode/)).toBeTruthy();
    // Plain: the file is fetched as it is. Coloured: it has to be built, so it waits for the dock.
    const save = () => screen.getByText("Download 3MF").closest("button") as HTMLButtonElement;
    await waitFor(() => expect(save().disabled).toBe(false));
    fireEvent.click(screen.getByRole("tab", { name: "texture" }));
    const none = screen.getAllByRole("button").find((b) => b.getAttribute("aria-pressed") === "false")!;
    fireEvent.click(none);
    await waitFor(() => expect(save().disabled).toBe(true));
    expect(screen.getByText(/downloads open when it's docked/)).toBeTruthy();
  });

  it("says so when the model was deleted from the Pocket", async () => {
    h.has = false;
    h.link = { ...h.link, peers: [intel, pocket()] };
    newChat("print3d", { photos: { front: photo() }, want: { id: "gone" } });
    render(<Print3D />);
    expect(await screen.findByText(/isn't on your computers any more/)).toBeTruthy();
  });

  it("says what to do for each reason", () => {
    expect(lockNote({ peers: [pocket(true)] as never })).toContain("game mode");
    expect(lockNote({ peers: [pocket()] as never })).toContain("isn't connected");
    expect(lockNote({ peers: [] })).toContain("Turn on the Pocket 4");
  });
});
