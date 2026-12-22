import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { baseOutline, compareOutline, dab, dropColour, fillArea, FINISHES, packPaint, photoColours, nearestIn, furthestIn, pickColours, placeLetters, readShape, readStl, rgb, swapColour, tidy, type PhotoView, type XY } from "@/lib/print-style";

/** A box cut into small squares: x, y, z sizes, standing on z = 0. */
function box(w: number, d: number, h: number, n = 12): Float32Array {
  const out: number[] = [];
  const side = (o: number[], u: number[], v: number[]) => {
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const p = (a: number, b: number) => [0, 1, 2].map((k) => Math.fround(o[k]! + (u[k]! * a) / n + (v[k]! * b) / n));
        out.push(...p(i, j), ...p(i + 1, j), ...p(i + 1, j + 1), ...p(i, j), ...p(i + 1, j + 1), ...p(i, j + 1));
      }
  };
  const x = -w / 2, y = -d / 2;
  side([x, y, 0], [w, 0, 0], [0, 0, h]); // front (-Y)
  side([-x, y, 0], [0, d, 0], [0, 0, h]); // +X
  side([-x, -y, 0], [-w, 0, 0], [0, 0, h]); // back
  side([x, -y, 0], [0, -d, 0], [0, 0, h]); // -X
  side([x, y, h], [w, 0, 0], [0, d, 0]); // top
  side([x, -y, 0], [w, 0, 0], [0, -d, 0]); // bottom
  return new Float32Array(out);
}
/** A photo that is one colour, or left/right halves, filling its box. */
function photo(turn: 0 | 1 | 2 | 3, w: number, h: number, left: number[], right = left): PhotoView {
  const rgba = new Uint8ClampedArray((w + 20) * (h + 20) * 4);
  for (let y = 10; y < h + 10; y++) for (let x = 10; x < w + 10; x++) rgba.set([...(x < 10 + w / 2 ? left : right), 255], (y * (w + 20) + x) * 4);
  return { turn, width: w + 20, height: h + 20, rgba, box: { x: 10, y: 10, w, h } };
}
const RED = [220, 20, 20], BLUE = [20, 20, 220], GREEN = [20, 180, 20];
const faces = (s: ReturnType<typeof readShape>, k: number, sign: number) => [...Array(s.count).keys()].filter((t) => s.normal[t * 3 + k]! * sign > 0.9);

describe("print colours", () => {
  const s = readShape(box(40, 20, 60));
  it("knows every triangle's neighbours", () => {
    expect(s.count).toBe(12 * 12 * 2 * 6);
    expect([...s.next].every((n) => n >= 0)).toBe(true); // closed
    expect(s.area.reduce((a, b) => a + b)).toBeCloseTo(2 * (40 * 20 + 40 * 60 + 20 * 60), 0);
  });
  it("puts each photo on its own side, left on the left", () => {
    const c = photoColours(s, [photo(0, 40, 60, RED, BLUE), photo(1, 20, 60, GREEN)], 0);
    const at = (t: number) => [...c.subarray(t * 3, t * 3 + 3)];
    for (const t of faces(s, 1, -1)) if (Math.abs(s.centre[t * 3]!) > 1) expect(at(t)).toEqual(s.centre[t * 3]! < 0 ? RED : BLUE);
    for (const t of faces(s, 0, 1)) expect(at(t)).toEqual(GREEN);
    // no photo of the back: it takes a neighbour's colour, never black
    for (const t of faces(s, 1, 1)) expect(at(t).some((v) => v > 100)).toBe(true);
  });
  it("finds the front from the outline, and turns the colours with it", () => {
    const good = compareOutline(s, [photo(0, 40, 60, RED), photo(1, 20, 60, RED)]);
    expect(good.front).toBe(0);
    expect(good.match).toBeGreaterThan(0.95);
    expect(compareOutline(s, [photo(0, 60, 60, RED), photo(1, 60, 60, RED)]).match).toBeLessThan(0.6); // the wrong object scores low
    const side = compareOutline(s, [photo(0, 20, 60, RED), photo(1, 40, 60, BLUE)]).front;
    expect(side % 2).toBe(1); // the narrow side is the front here
    const c = photoColours(s, [photo(0, 20, 60, RED)], 1);
    expect([...c.subarray(faces(s, 0, 1)[0]! * 3).subarray(0, 3)]).toEqual(RED);
  });
  it("hides what's behind something else", () => {
    const front = box(10, 2, 30), back = box(40, 2, 60);
    for (let i = 1; i < front.length; i += 3) front[i]! -= 20;
    const two = readShape(new Float32Array([...front, ...back]));
    const v = photo(0, 40, 60, BLUE);
    for (let y = 40; y < 70; y++) for (let x = 25; x < 35; x++) v.rgba.set([...RED, 255], (y * v.width + x) * 4);
    const c = photoColours(two, [v], 0);
    for (const t of faces(two, 1, -1)) if (t >= front.length / 9 && Math.abs(two.centre[t * 3]!) < 3 && two.centre[t * 3 + 2]! < 27) expect(c[t * 3 + 2]).toBe(220); // blue, not the red thing before it
  });
  it("boils down to the filaments asked for, biggest first", () => {
    const raw = photoColours(s, [photo(0, 40, 60, RED, BLUE), photo(1, 20, 60, GREEN), photo(2, 40, 60, RED), photo(3, 20, 60, RED)], 0);
    const three = pickColours(s, raw, 3);
    expect(three.palette).toHaveLength(3);
    expect(rgb(three.palette[0]!)[0]).toBeGreaterThan(200);
    expect(pickColours(s, raw, 2).palette).toHaveLength(2);
    expect(pickColours(s, raw, 9).palette).toHaveLength(3); // never invents colours
    expect(Math.max(...three.paint)).toBe(2);
  });
  it("removes specks but keeps real areas", () => {
    const p = new Uint8Array(s.count);
    p[5] = 1;
    for (const t of faces(s, 2, 1)) p[t] = 2;
    const out = tidy(s, p);
    expect(out[5]).toBe(0);
    expect(faces(s, 2, 1).filter((t) => out[t] === 2).length).toBeGreaterThan(faces(s, 2, 1).length * 0.95); // corners may round off
  });
  it("brush, fill, swap and remove", () => {
    const p = new Uint8Array(s.count);
    const f = faces(s, 1, -1);
    expect(fillArea(s, p, f[0]!, 1, 30)).toBe(true);
    expect(p.reduce((a, b) => a + b, 0)).toBe(f.length); // stops at the box's edges
    expect(fillArea(s, p, f[0]!, 1, 30)).toBe(false);
    const q = new Uint8Array(s.count);
    dab(s, q, s.centre.subarray(f[0]! * 3, f[0]! * 3 + 3), f[0]!, 8, 3);
    expect(q[f[0]!]).toBe(3);
    expect(faces(s, 1, 1).every((t) => q[t] === 0)).toBe(true);
    expect([...swapColour(new Uint8Array([0, 1, 2]), 1, 2)]).toEqual([0, 2, 2]);
    expect(dropColour(["a", "b", "c"], new Uint8Array([0, 1, 2]), 1, 2)).toEqual({ palette: ["a", "c"], paint: new Uint8Array([0, 1, 1]) });
    expect(dropColour(["a", "b", "c"], new Uint8Array([0, 1, 2]), 0, 1).paint).toEqual(new Uint8Array([0, 0, 1]));
  });
});

describe("reading the preview file", () => {
  it("reads a binary STL in order and refuses anything else", () => {
    const pos = box(4, 4, 4, 1);
    const n = pos.length / 9;
    const d = new DataView(new ArrayBuffer(84 + n * 50));
    d.setUint32(80, n, true);
    pos.forEach((v, i) => d.setFloat32(84 + Math.floor(i / 9) * 50 + 12 + (i % 9) * 4, v, true));
    expect([...readStl(d.buffer)]).toEqual([...pos]);
    expect(() => readStl(new TextEncoder().encode("solid nope").buffer as ArrayBuffer)).toThrow();
  });
  it("keeps a box's edges sharp in the view", () => {
    const s = readShape(box(4, 4, 4, 2));
    expect(s.smooth.subarray(0, 3)[1]).toBeCloseTo(-1);
  });
  it("finds the most and least alike colour", () => {
    expect(nearestIn(["#ffffff", "#cc1111", "#1111cc"], "#ff0000")).toBe(1);
    expect(furthestIn(["#ffffff", "#eeeeee", "#101010"], "#ffffff")).toBe(2);
  });
});

describe("print base", () => {
  const s = readShape(box(40, 20, 60, 2));
  const turnsLeft = (r: XY[]) => r.every((p, i) => { const q = r[(i + 1) % r.length]!, n = r[(i + 2) % r.length]!; return (q[0] - p[0]) * (n[1] - q[1]) - (q[1] - p[1]) * (n[0] - q[0]) > -1e-6; });
  it("is bigger than the model on every side, whatever the shape", () => {
    const sq = baseOutline(s, { shape: "square", margin: 5, bevel: 1 }, 0, null);
    expect(sq.size[0]).toBeCloseTo(50);
    expect(sq.size[1]).toBeCloseTo(30);
    for (const shape of ["round", "hex", "square"] as const) {
      const b = baseOutline(s, { shape, margin: 5, bevel: 1 }, 0, null);
      expect(turnsLeft(b.outline)).toBe(true);
      expect(b.outline).toHaveLength(b.top.length);
      if (shape !== "square") for (const [x, y] of b.outline) expect(Math.hypot(x, y)).toBeGreaterThan(Math.hypot(20, 10) + 4.9);
    }
  });
  it("makes room for the name in front, also when the model is turned", () => {
    const b = baseOutline(s, { shape: "square", margin: 3, bevel: 1 }, 0, [60, 8]);
    expect(b.label![1]).toBeCloseTo(-10 - 1.5 - 4);
    expect(b.size[0]).toBeCloseTo(60 + 8);
    const t = baseOutline(s, { shape: "square", margin: 3, bevel: 1 }, 1, [60, 8]);
    expect(t.label![0]).toBeGreaterThan(20); // the front is +X now
    const [[p]] = placeLetters([[[1, 0]]], [0, 0], 1) as [[XY]];
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(1);
  });
});

describe("what goes to the laptop", () => {
  it("knows the same textures as the kit", () => {
    const kit = readFileSync("scripts/og_print.py", "utf8");
    expect(kit).toContain(`FINISHES = (${FINISHES.map((f) => `"${f.id}"`).join(", ")})`);
  });
  it("packs the paint small, as zlib", async () => {
    const b = await packPaint(new Uint8Array(120_000).fill(3));
    expect(b.length).toBeLessThan(1000);
    expect(atob(b).charCodeAt(0)).toBe(0x78);
  });
});
