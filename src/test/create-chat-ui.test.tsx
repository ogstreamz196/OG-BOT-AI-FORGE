import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Create } from "@/components/studio/Create";
import { buildHandoff } from "@/lib/build-handoff";
import { _resetChats, currentChat, newChat } from "@/lib/chats";
import { connectors } from "@/lib/connectors";
import type { Msg } from "@/lib/create-chat";
import { OPEN_TOOL_EVENT } from "@/lib/open-tool";

/** A stand-in PC: Ollama with a small model, no ComfyUI. `answer` is what the model says next. */
let answer: (body: { messages: { role: string; content: string }[] }, signal?: AbortSignal | null) => Promise<Response> | Response;
const asked: { messages: { role: string; content: string }[] }[] = [];
const says = (o: object) => new Response(JSON.stringify({ message: { content: JSON.stringify({ studio: null, plan: [], ...o }) } }));
let aiOn = true;

beforeEach(() => {
  aiOn = true;
  asked.length = 0;
  answer = () => says({ intent: "chat", reply: "All good here! What shall we make?" });
  connectors.toggle("ollama", true);
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const u = String(url);
    if (aiOn && u.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: "llama3.2:3b" }] }));
    if (aiOn && u.endsWith("/api/chat")) {
      const body = JSON.parse(String(init!.body));
      asked.push(body);
      return answer(body, init!.signal);
    }
    throw new Error("offline");
  });
});
afterEach(() => {
  cleanup();
  _resetChats();
  vi.restoreAllMocks();
});

const send = async (text: string, button = "Create") => {
  fireEvent.change(screen.getByLabelText("Describe what to create"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: button }));
  });
};
const page = async (p = {}) => {
  const r = render(<Create {...p} />);
  await waitFor(() => expect(screen.getByText(aiOn ? /AI engine ready/ : /AI engine offline/)).toBeInTheDocument());
  return r;
};
const picture = () => currentChat("image").state;

describe("chat on the Create page", () => {
  it("“hows it going” gets a reply and starts nothing", async () => {
    await page();
    await send("hows it going");
    expect(await screen.findByText(/All good here/)).toBeInTheDocument();
    expect(picture()["prompt"]).toBeUndefined();
    expect(screen.getByLabelText("Describe what to create")).toHaveValue("");
  });

  it("“make me a picture of a red dragon” starts straight away, without asking anything", async () => {
    await page();
    await send("make me a picture of a red dragon");
    expect(await screen.findByText("Image", { selector: ".font-semibold" })).toBeInTheDocument();
    expect(picture()).toMatchObject({ prompt: "make me a picture of a red dragon" });
    expect(asked).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Start" })).not.toBeInTheDocument();
  });

  it("“a trailer with music” gives a plan that waits for Start, then opens the right studio filled in", async () => {
    answer = () => says({ intent: "discuss", reply: "Here's the plan.", plan: [{ tool: "musicvideo", why: "The scenes" }, { tool: "music", why: "The tune" }, { tool: "blender", why: "made up" }] });
    await page();
    await send("I want a trailer with music");
    const card = await screen.findByRole("region", { name: "Tool plan" });
    expect(within(card).getAllByRole("listitem")).toHaveLength(2);
    expect(within(card).getByText(/image and video engine is off/)).toBeInTheDocument();
    expect(within(card).queryByText(/blender/i)).not.toBeInTheDocument();
    expect(currentChat("musicvideo").state["themes"]).toBeUndefined();
    await act(async () => void fireEvent.click(within(card).getByRole("button", { name: "Start" })));
    expect(currentChat("musicvideo").state["themes"]).toBe("I want a trailer with music");
    fireEvent.click(screen.getByRole("button", { name: "Back to chat" }));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Next: Beat Sketchpad" })));
    expect(currentChat("music").state["prompt"]).toBe("I want a trailer with music");
  });

  it("“yes” doesn't press Start for them", async () => {
    answer = () => says({ intent: "discuss", reply: "Plan", plan: [{ tool: "music", why: "" }, { tool: "image", why: "" }] });
    await page();
    await send("I want a trailer with music");
    await send("yes");
    expect(await screen.findByText(/Press Start on the plan/)).toBeInTheDocument();
    expect(asked).toHaveLength(1);
  });

  it("AI engine off: says so at once, with Try again, and no spinner", async () => {
    aiOn = false;
    await page();
    await send("hows it going");
    expect(screen.getByText(/The AI engine is off/)).toBeInTheDocument();
    expect(screen.queryByText(/thinking/)).not.toBeInTheDocument();
    aiOn = true;
    cleanup();
    await page();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(await screen.findByText(/All good here/)).toBeInTheDocument();
    expect(screen.queryByText(/The AI engine is off/)).not.toBeInTheDocument();
  });

  it("an engine that hangs can be stopped", async () => {
    answer = (_b, signal) => new Promise((_ok, bad) => signal!.addEventListener("abort", () => bad(new DOMException("x", "AbortError"))));
    await page();
    await send("hows it going");
    expect(screen.getByText(/OG BOT is thinking/)).toBeInTheDocument();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Stop" })));
    expect(await screen.findByText("Stopped.")).toBeInTheDocument();
  });

  it("customers never see Print 3D in a plan; D.EV does", async () => {
    answer = () => says({ intent: "discuss", reply: "Plan", plan: [{ tool: "print3d", why: "" }, { tool: "image", why: "" }] });
    await page();
    await send("I'm thinking about a little dragon statue");
    expect(within(await screen.findByRole("region", { name: "Tool plan" })).getAllByRole("listitem")).toHaveLength(1);
    expect(asked[0]!.messages[0]!.content).not.toMatch(/print3d/);
    cleanup();
    _resetChats();
    const opened = vi.fn();
    window.addEventListener(OPEN_TOOL_EVENT, opened);
    await page({ dev: true });
    await send("I'm thinking about a little dragon statue");
    await act(async () => void fireEvent.click(await screen.findByRole("button", { name: "Start" })));
    expect(opened).toHaveBeenCalled();
    expect(currentChat("print3d").state["ask"]).toBe("I'm thinking about a little dragon statue");
    window.removeEventListener(OPEN_TOOL_EVENT, opened);
  });

  it("Chat mode says Send, keeps the history, and New chat clears the page", async () => {
    await page();
    fireEvent.click(screen.getByRole("radio", { name: "Chat" }));
    expect(screen.queryByRole("button", { name: "Create" })).not.toBeInTheDocument();
    await send("hows it going", "Send");
    await screen.findByText(/All good here/);
    await send("what can you do?", "Send");
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    fireEvent.click(screen.getByRole("button", { name: "New chat" }));
    expect(screen.queryByText("hows it going")).not.toBeInTheDocument();
    expect(screen.getByText("What will you create?")).toBeInTheDocument();
  });

  it("the other buttons make exactly what they say, without sorting", async () => {
    const build = vi.spyOn(buildHandoff, "send").mockImplementation(() => {});
    await page();
    fireEvent.click(screen.getByRole("radio", { name: "Website" }));
    await send("make a song about cats");
    expect(build).toHaveBeenCalledWith("make a song about cats");
    expect(asked).toHaveLength(0);
    fireEvent.click(screen.getByRole("radio", { name: "Image" }));
    await send("hows it going");
    expect(picture()["prompt"]).toBe("hows it going");
    expect(picture()["go"] ?? false).toBe(false);
  });

  it("a talk from hours ago starts a fresh page, unless it was picked from the list", async () => {
    const old: Msg[] = [{ id: "1", role: "user", text: "old idea", at: Date.now() - 8 * 3_600_000 }];
    newChat("chat", { messages: old });
    await page();
    expect(screen.queryByText("old idea")).not.toBeInTheDocument();
    cleanup();
    newChat("chat", { messages: old, opens: 1 });
    await page();
    expect(screen.getByText("old idea")).toBeInTheDocument();
  });
});
