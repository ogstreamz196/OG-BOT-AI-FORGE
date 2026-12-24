import { describe, expect, it } from "vitest";
import { forgeReplyText } from "@/components/studio/Machines";

describe("Forge switch on the website says what really happened (kit 1.9.28)", () => {
  it("only says ready for gaming when the memory was really freed", () => {
    expect(forgeReplyText(false, true, { ok: true, released: true, still_running: [] })).toBe(
      "Off: memory freed, ready for gaming",
    );
    const left = forgeReplyText(false, true, {
      ok: false,
      released: false,
      still_running: ["python.exe"],
    });
    expect(left).toContain("still running: python.exe");
    expect(left).not.toContain("ready for gaming");
  });

  it("names the model kept for the signal engine, errors and silence", () => {
    expect(
      forgeReplyText(false, true, {
        ok: true,
        released: true,
        kept_for_signal_engine: "qwen2.5:1.5b",
      }),
    ).toContain("qwen2.5:1.5b stays loaded for the OG SIGNAL ENGINE");
    expect(forgeReplyText(false, true, { ok: false, state: "ERROR", error: "disk" })).toBe(
      "Something went wrong: disk",
    );
    expect(forgeReplyText(false, false, null)).toBe("That machine didn't answer");
    expect(forgeReplyText(true, true, { ok: true, state: "STARTING" })).toContain("starting");
  });
});
