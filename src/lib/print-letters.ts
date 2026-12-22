import type { FontData } from "three/examples/jsm/loaders/FontLoader.js";
import type { XY } from "./print-style";

/** Letters as outlines with holes, in mm, centred on 0,0. The font loads only when a name is typed. */
export type Letter = { outline: XY[]; holes: XY[][] };
export type Letters = { letters: Letter[]; size: XY };

export async function makeLetters(name: string, height: number): Promise<Letters | null> {
  const [{ Font }, data] = await Promise.all([
    import("three/examples/jsm/loaders/FontLoader.js"),
    import("three/examples/fonts/helvetiker_bold.typeface.json"),
  ]);
  const font = new Font(((data as { default?: unknown }).default ?? data) as FontData);
  // The font's capitals are 0.72 of its size, so it's scaled to the height asked for.
  const raw = font.generateShapes(name, 10).map((s) => {
    const p = s.extractPoints(5);
    const xy = (v: { x: number; y: number }[]): XY[] => v.map((q) => [q.x, q.y]);
    return { outline: xy(p.shape), holes: p.holes.map(xy) };
  });
  const all = raw.flatMap((l) => l.outline);
  if (!all.length) return null;
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const k = height / 10 / 0.72; // capitals come out `height` mm tall
  const put = ([x, y]: XY): XY => [(x - (x0 + x1) / 2) * k, (y - (y0 + y1) / 2) * k];
  return { letters: raw.map((l) => ({ outline: l.outline.map(put), holes: l.holes.map((h) => h.map(put)) })), size: [(x1 - x0) * k, (y1 - y0) * k] };
}
