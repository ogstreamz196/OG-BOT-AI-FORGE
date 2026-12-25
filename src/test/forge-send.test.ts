import { describe, expect, it } from "vitest";
import { isCar } from "@/lib/object-look";
import { buildPictures, buildPrint } from "../../scripts/forge-send";
import { dollPrompt } from "@/lib/doll-look";
import type { MakeBody } from "@/lib/print3d";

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
  it("always draws a car's sides, even when the AI isn't sure, and asks for four wheels", () => {
    const b = buildPrint({ ...spec, look: { ...look, sure: "low", width_mm: 0 } }, "abcd", () => 1) as ReturnType<typeof buildPrint> & { drawn?: { car?: boolean; draw?: unknown[] } };
    expect(b.make.car).toBe(true);
    expect(b.drawn?.car).toBe(true);
    expect(b.drawn?.draw).toHaveLength(3);
    const dog = buildPrint({ ...spec, look: { ...look, kind: "dog", sure: "low" } }, "abcd", () => 1);
    expect(dog).not.toHaveProperty("drawn");
    expect(dog.make).not.toHaveProperty("car");
  });
  it("knows a car from other things", () => {
    for (const kind of ["car", "Sports car", "van", "pickup truck"]) expect(isCar({ kind })).toBe(true);
    for (const kind of ["dog", "carving", "scarf", "motorcycle", "toy car", ""]) expect(isCar({ kind })).toBe(false);
  });
  it("draws the doll from the photo, then every side from the doll", () => {
    const b = buildPrint({ ...spec, doll: true }, "abcd", () => 1) as ReturnType<typeof buildPrint> & { drawn: MakeBody };
    const reads = b.drawn.draw!.map((d) => d.graphs[0]!["load0"]!.inputs["image"]);
    expect(b.drawn.draw!.map((d) => d.id)).toEqual(["front", "back", "left", "right"]);
    expect(reads).toEqual(["og-print-abcd-front.png", ...Array(3).fill("og-print-abcdai-front.png")]);
    expect(b.drawn.photos.map((p) => p.file)).not.toContain("og-print-abcd-front.png"); // the photo itself never shapes the doll
    expect(dollPrompt("front")).not.toMatch(/glasses/); // naming them put glasses on someone without any (test, 2026-12-25)
    expect(dollPrompt("front")).toContain("fully dressed");
    expect(dollPrompt("front")).toContain("never lighter");
    expect(dollPrompt("front", "deep brown skin, red coat.")).toContain("This person has: deep brown skin, red coat. The doll");
  });
  it("makes pictures one from another", () => {
    const b = buildPictures({ title: "P", photos: [{ id: "front", png: "x" }], draw: [{ name: "one", from: "front", text: "a" }, { name: "two", from: "one", text: "b" }] }, "abcd", () => 1);
    expect(b.draw.map((d) => d.graph["load0"]!.inputs["image"])).toEqual(["og-print-abcd-front.png", "og-print-abcd-one.png"]);
  });
});
