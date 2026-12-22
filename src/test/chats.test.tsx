import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/** Computers that keep chats exactly as ChatShelf in og_jobs.py does. */
const h = vi.hoisted(() => {
  type Head = { id: string; updated: number; data: string; files: string[]; title: string };
  class Shelf {
    chats = new Map<string, Head>();
    removed: string[] = [];
    files = new Map<string, Blob>();
    up = true;
    async call(path: string, init?: RequestInit): Promise<Response> {
      if (!this.up) throw new Error("off");
      const say = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
      const file = path.split("/")[4];
      if (file) {
        const at = path.slice(10);
        if (init?.method === "POST") return this.files.set(at, init.body as Blob), say({ ok: true });
        const b = this.files.get(at);
        return b ? ({ ok: true, status: 200, blob: async () => b } as Response) : say({}, 404);
      }
      if (init?.method !== "POST") return say({ items: [...this.chats.values()], removed: this.removed });
      const b = JSON.parse(String(init.body)) as { chat: Head; was: number; remove?: string[] };
      if (b.remove) {
        for (const id of b.remove) this.chats.delete(id), this.removed.push(id);
        return say({ ok: true });
      }
      if (this.removed.includes(b.chat.id)) return say({}, 410);
      const old = this.chats.get(b.chat.id);
      if (old?.updated === b.chat.updated) return say({ ok: true });
      if (old && (old.updated > b.chat.updated || old.updated > b.was)) return say({}, 409);
      const missing = [b.chat.data, ...b.chat.files].filter((f) => !this.files.has(`${b.chat.id}/${f}`));
      if (missing.length) return say({ missing });
      this.chats.set(b.chat.id, b.chat);
      return say({ ok: true });
    }
  }
  return { Shelf, pocket: new Shelf(), intel: new Shelf(), link: { mode: "local", base: "http://pocket", status: null, message: "", peers: [] as { id: "pocket" | "intel" }[] } };
});
vi.mock("@/lib/drive-link", async (orig) => ({
  ...(await orig<typeof import("@/lib/drive-link")>()),
  driveLink: { get: () => h.link, subscribe: () => () => {} },
  useDriveLink: () => h.link,
  peerFetch: (p: { id: "pocket" | "intel" }, path: string, init?: RequestInit) => h[p.id].call(path, init),
}));

import { _resetChats, currentChat, defineTool, deleteChat, mergeChats, newChat, openChat, renameChat, screens, syncChats, useChats, type ChatHead, type ChatItem, type Kept } from "@/lib/chats";
import { ChatSidebar, dayGroup } from "@/components/studio/ChatSidebar";

// jsdom's Blob can't be read; the app only needs these two.
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise((ok) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as ArrayBuffer);
    r.readAsArrayBuffer(this);
  });
};
Blob.prototype.text ??= async function (this: Blob) {
  return new TextDecoder().decode(await this.arrayBuffer());
};

delete screens.print3d; // a stand-in tool, below, instead of the real screen
type S = { words?: string; photo?: Blob; running?: boolean };
defineTool("print3d", {
  keys: ["words", "photo"],
  busy: (s) => (s as S).running === true,
  save: async (s, keep) => {
    const { words, photo } = s as S;
    return words ? { title: words, data: { words, photo: photo ? await keep(photo) : null } } : null;
  },
  load: async (d, file) => {
    const { words, photo } = d as { words: string; photo: Kept | null };
    return { words, ...(photo ? { photo: await file(photo) } : {}) };
  },
});

let list: ChatItem[] = [];
function Watch() {
  list = useChats();
  return null;
}
/** A different device: nothing remembered, the same computers. */
const otherDevice = () => (_resetChats(), localStorage.clear());

beforeEach(() => {
  cleanup();
  otherDevice();
  h.pocket = new h.Shelf();
  h.intel = new h.Shelf();
  h.link.peers = [{ id: "pocket" }, { id: "intel" }];
  render(<Watch />);
});

describe("chat history", () => {
  it("carries on a chat, photo and all, on another device", async () => {
    const c = newChat("print3d");
    c.set("words", "A dragon");
    c.set("photo", new Blob(["dragon photo"], { type: "image/png" }));
    await c.flush();
    await syncChats();
    expect([h.pocket.chats.size, h.intel.chats.size]).toEqual([1, 1]);
    await act(async () => otherDevice());
    await act(() => syncChats());
    expect(list[0]).toMatchObject({ title: "A dragon", here: false, on: ["pocket", "intel"] });
    const o = await openChat(c.id);
    expect((o.state as S).words).toBe("A dragon");
    expect(await (o.state as Required<S>).photo.text()).toBe("dragon photo");
    expect((o.state as Required<S>).photo.type).toBe("image/png");
    o.set("words", "A red dragon");
    await o.flush();
    await syncChats();
    expect([...h.intel.chats.values()].map((x) => x.title)).toEqual(["A red dragon"]);
  });

  it("works with the computers off and catches them up later", async () => {
    h.pocket.up = h.intel.up = false;
    const c = newChat("print3d", { words: "Offline" });
    await c.flush();
    await act(() => syncChats());
    expect(list[0]).toMatchObject({ title: "Offline", here: true, on: [] });
    h.intel.up = true;
    await act(() => syncChats());
    expect(list[0]!.on).toEqual(["intel"]);
    h.pocket.up = true;
    await act(() => syncChats());
    expect(h.pocket.chats.size).toBe(1);
  });

  it("keeps both versions when two devices change the same chat", async () => {
    const c = newChat("print3d", { words: "Start" });
    await c.flush();
    await syncChats();
    const there = h.pocket.chats.get(c.id)!;
    for (const s of [h.pocket, h.intel]) s.chats.set(c.id, { ...there, title: "From the phone", updated: there.updated + 50_000 });
    c.set("words", "From the laptop");
    await c.flush();
    await act(() => syncChats());
    expect([...h.pocket.chats.values()].map((x) => x.title).sort()).toEqual(["From the laptop (from this device)", "From the phone"]);
    expect(list.length).toBe(2);
    c.set("words", "From the laptop again");
    await c.flush();
    await act(() => syncChats());
    expect(list.length).toBe(2);
  });

  it("deletes everywhere, even on a computer that was off, and a running job can't bring it back", async () => {
    const c = newChat("print3d", { words: "Gone" });
    await c.flush();
    await syncChats();
    h.intel.up = false;
    await act(() => deleteChat(c.id));
    expect([h.pocket.chats.size, h.intel.chats.size]).toEqual([0, 1]);
    c.set("words", "late result");
    await c.flush();
    h.intel.up = true;
    await act(() => syncChats());
    expect([h.pocket.chats.size, h.intel.chats.size, list.length]).toEqual([0, 0, 0]);
  });

  it("never saves an empty chat, and leaving a chat keeps its work going", async () => {
    const empty = newChat("print3d");
    empty.touch();
    await empty.flush();
    expect(list).toEqual([]);
    const a = newChat("print3d", { words: "Busy one", running: true });
    await act(() => a.flush());
    for (let i = 0; i < 6; i++) await act(() => newChat("print3d", { words: `Other ${i}` }).flush());
    a.set("words", "Finished meanwhile");
    a.set("running", false);
    await act(() => a.flush());
    expect(await openChat(a.id)).toBe(a);
    expect(currentChat("print3d")).toBe(a);
    expect(list.find((x) => x.id === a.id)!.title).toBe("Finished meanwhile");
  });

  it("keeps a name given by hand", async () => {
    const c = newChat("print3d", { words: "Words" });
    await c.flush();
    await act(() => renameChat(c.id, "Birthday present"));
    c.set("words", "Other words");
    await act(() => c.flush());
    expect(list.map((x) => x.title)).toEqual(["Birthday present"]);
  });

  it("says which computer to turn on", async () => {
    const c = newChat("print3d", { words: "On the Pocket" });
    await c.flush();
    h.link.peers = [{ id: "pocket" }];
    await syncChats();
    await act(async () => otherDevice());
    await act(() => syncChats());
    h.link.peers = [];
    await act(() => syncChats());
    expect(list[0]!.title).toBe("On the Pocket");
    await expect(openChat(c.id)).rejects.toThrow(/Turn on the .*Pocket/);
  });
});

describe("the list", () => {
  const head = (id: string, updated: number): ChatHead => ({ id, tool: "image", title: id, named: false, thumb: "", tag: "", created: 1, updated, data: "", files: [] });
  it("shows the newest version of each, without deleted ones", () => {
    const out = mergeChats([head("a", 5), head("x", 9)], [["pocket", { items: [head("a", 7), head("b", 6)], removed: ["x"] }]], new Set());
    expect(out.map((c) => [c.id, c.updated, c.here])).toEqual([["a", 7, false], ["b", 6, false]]);
  });
  it("groups by day", () => {
    const now = new Date(2026, 11, 22, 12);
    expect([0, 1, 3, 20].map((d) => dayGroup(new Date(2026, 11, 22 - d, 9).getTime(), now))).toEqual(["Today", "Yesterday", "Previous 7 days", "Previous 30 days"]);
  });
  it("finds, renames and deletes from the sidebar", async () => {
    for (const w of ["Dragon", "Castle"]) await act(() => newChat("print3d", { words: w }).flush());
    render(<ChatSidebar dev={false} showing="print3d" onClose={() => {}} />);
    expect(screen.getByText("Today")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Rename: Dragon"));
    fireEvent.change(screen.getByLabelText("Chat name"), { target: { value: "Red dragon" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(screen.getByText("Red dragon")).toBeTruthy());
    fireEvent.click(screen.getByLabelText("Delete: Castle"));
    fireEvent.click(screen.getByText("Delete"));
    await waitFor(() => expect(screen.queryByText("Castle")).toBeNull());
  });
});
