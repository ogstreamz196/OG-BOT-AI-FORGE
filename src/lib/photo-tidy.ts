/**
 * Photos sent from a phone are often screenshots: black bars above and below, and the object small in the middle (the owner's
 * two failed prints, 2026-12-24). PrintMe's web/trim.js does the same.
 */
export type Rect = { x: number; y: number; w: number; h: number };

/** The picture without flat bars round it. A bar is one flat colour and stops dead where the photo starts, so an object on a plain background is left alone. Pure + tested. */
export function insideBars({ data, width: w, height: h }: { data: Uint8ClampedArray; width: number; height: number }): Rect {
  const scan = (long: number, wide: number, at: (n: number, j: number) => number): [number, number] => {
    const share = (n: number, c: number[]) => {
      let k = 0, all = 0;
      for (let j = 0; j < wide; j += 2) {
        const o = at(n, j);
        all++;
        if (Math.abs(data[o]! - c[0]!) + Math.abs(data[o + 1]! - c[1]!) + Math.abs(data[o + 2]! - c[2]!) > 40) k++;
      }
      return k / all;
    };
    const side = (from: number, step: number) => {
      const c = [0, 1, 2].map((q) => {
        const l: number[] = [];
        for (let j = 0; j < wide; j += 4) l.push(data[at(from, j) + q]!);
        return l.sort((a, b) => a - b)[l.length >> 1]!;
      });
      if (share(from, c) >= 0.02) return 0;
      const full = Math.max(...c) < 26 ? 0.6 : 0.96; // a dark photo can hide against black bars; any other colour must end across the whole width
      const busy = Array.from({ length: long }, (_, n) => share(from + step * n, c));
      for (let n = 4; n < long - 12; n++) if (busy[n]! > full && busy[n - 4]! < 0.2 && busy.slice(n, n + 12).every((v) => v > full - 0.1)) return n < long * 0.04 ? 0 : n + 1;
      return 0;
    };
    const a = side(0, 1), b = side(long - 1, -1);
    return long - a - b > long * 0.12 ? [a, long - b] : [0, long];
  };
  const [y0, y1] = scan(h, w, (n, j) => (n * w + j) * 4);
  const [x0, x1] = scan(w, y1 - y0, (n, j) => ((y0 + j) * w + n) * 4);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The part of a photo to work from: the AI's box round the object (0 to 1000: left, top, right, bottom) with some room, or null for all of it. Pure + tested. */
export function zoomTo(box: number[] | null | undefined, w: number, h: number): Rect | null {
  if (!box || box.length !== 4 || !box.every((v) => v >= 0 && v <= 1000)) return null;
  const [x0, y0, x1, y1] = box as [number, number, number, number];
  if (x1 - x0 < 60 || y1 - y0 < 60) return null; // too small to be sure of
  const room = 0.06 * Math.max(((x1 - x0) / 1000) * w, ((y1 - y0) / 1000) * h);
  const x = Math.max(0, Math.round((x0 / 1000) * w - room)), y = Math.max(0, Math.round((y0 / 1000) * h - room));
  const r = { x, y, w: Math.min(w, Math.round((x1 / 1000) * w + room)) - x, h: Math.min(h, Math.round((y1 / 1000) * h + room)) - y };
  return r.w * r.h < w * h * 0.85 ? r : null;
}

export function crop(src: HTMLCanvasElement, r: Rect | null): HTMLCanvasElement {
  if (!r) return src;
  const c = document.createElement("canvas");
  c.width = r.w;
  c.height = r.h;
  c.getContext("2d")!.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return c;
}

/** Cut the bars off a photo that was just opened. */
export function trimBars(src: HTMLCanvasElement): HTMLCanvasElement {
  const k = Math.min(1, 700 / Math.max(src.width, src.height));
  const t = document.createElement("canvas");
  t.width = Math.max(1, Math.round(src.width * k));
  t.height = Math.max(1, Math.round(src.height * k));
  const g = t.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, t.width, t.height);
  const r = insideBars(g.getImageData(0, 0, t.width, t.height));
  if (r.w === t.width && r.h === t.height) return src;
  return crop(src, { x: Math.round(r.x / k), y: Math.round(r.y / k), w: Math.floor(r.w / k), h: Math.floor(r.h / k) });
}
