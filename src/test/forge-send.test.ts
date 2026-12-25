import { describe, expect, it } from "vitest";
import { buildPrint } from "../../scripts/forge-send";

// Kit 1.9.51 private inbox: a cloud Claude builds the studio's own print plan (scripts/og_inbox.py runs it).
const look = { name: "Smart ForTwo", kind: "car", sure: "high" as const, clues: "", angles: ["front three-quarter" as const], noses: ["left" as const], same_sides: true, width_mm: 1663, length_mm: 2695, height_mm: 1555, colours: [], details: "" };
const spec = { title: "Car", height_mm: 63, printer: "h3c", photos: [{ id: "front" as const, png: "x" }] };

describe("sending a print to the Pocket", () => {
  it("draws the sides a three-quarter photo doesn't show and mirrors the other one", () => {
    const b = buildPrint({ ...spec, look }, "abcd", () => 1) as ReturnType<typeof buildPrint> & { drawn: { photos: { id: string; file: string; mirror?: boolean }[]; draw: { id: string }[] } };
    expect(b.drawn.draw.map((d) => d.id)).toEqual(["front", "left", "back"]);
    expect(b.drawn.photos).toHaveLength(4);
    expect(b.drawn.photos.find((p) => p.id === "right")).toMatchObject({ mirror: true, file: "og-print-abcdai-left.png" });
    expect(b.make.photos).toHaveLength(1);
  });
  it("works from the photo alone without a look", () => {
    expect(buildPrint(spec, "abcd", () => 1)).not.toHaveProperty("drawn");
  });
});
