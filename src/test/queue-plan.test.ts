import { describe, expect, it } from "vitest";
import { queueBody, queuePhotoName } from "@/lib/print3d";

// Forge #49: a print queued on the Intel carries the same plan as one started now, plus its job history id.
const photo = (id: "front" | "back" | "left" | "right") => ({ id, label: id, png: "iVBORw0KGgo=" });
const base = { title: "3D print, 100 mm", stamp: "abc123", tries: 1, height_mm: 100, printer: "h3c", seed: () => 7 };

describe("queued Print 3D plan", () => {
  it("sends the job history id", () => {
    expect(queueBody({ ...base, photos: [photo("front")], session: "job-xyz123" }).session).toBe("job-xyz123");
    expect("session" in queueBody({ ...base, photos: [photo("front")] })).toBe(false);
  });

  it("builds only from the photos of the same object, but still sends every photo", () => {
    const b = queueBody({ ...base, photos: [photo("front"), photo("back"), photo("left")], keep: ["front", "left"] });
    expect(b.photos.map((p) => p.name)).toEqual(["front", "back", "left"].map((id) => queuePhotoName("abc123", id as "front")));
    expect(b.make.photos.map((p) => p.id)).toEqual(["front", "left"]);
    const wanted = new Set(b.make.photos.map((p) => p.file));
    expect([...wanted].every((f) => b.photos.some((p) => p.name === f))).toBe(true);
    expect(JSON.stringify(b.make.cutout)).not.toContain(queuePhotoName("abc123", "back"));
  });

  it("falls back to every photo when none is marked the same object", () => {
    const b = queueBody({ ...base, photos: [photo("front"), photo("back")], keep: [] });
    expect(b.make.photos.map((p) => p.id)).toEqual(["front", "back"]);
  });
});
