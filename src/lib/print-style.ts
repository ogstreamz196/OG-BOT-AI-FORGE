/**
 * Colour, texture and base for Print 3D (the owner, 2026-12-22: "Allow me to add colour texture and base just like
 * meshi", "more control", "set printer to h3c"). Everything here is plain maths on the preview model: one colour number
 * per triangle, shown live and sent to the laptop, where og_print.py builds the real file and checks it again.
 * Millimetres, Z up, the model standing on z = 0, its front facing -Y (glTF's front) until `front` turns it.
 */
export type RGB = [number, number, number];
export type Quarter = 0 | 1 | 2 | 3;
export type XY = [number, number];

export const MAX_COLOURS = 9; // the H3C's nine tools: one filament each, no waste from changing colour
export const FINISHES = [
  { id: "ribs", label: "Ribs" },
  { id: "ripple", label: "Ripple" },
  { id: "dimples", label: "Dimples" },
  { id: "diamond", label: "Diamond" },
  { id: "rough", label: "Stone" },
] as const;
export type FinishKind = (typeof FINISHES)[number]["id"];
export type Finish = { kind: FinishKind; depth: number; size: number; colour: number };
export const BASES = [
  { id: "round", label: "Round" },
  { id: "square", label: "Square" },
  { id: "hex", label: "Hexagon" },
] as const;
export type BaseShape = (typeof BASES)[number]["id"];
export type BaseSettings = { shape: BaseShape; margin: number; thickness: number; bevel: number; colour: number; name: string; nameSize: number; nameColour: number };

/** The same patterns as finish_height() in og_print.py, so the picture matches the print. */
export const FINISH_GLSL = `
float ogFinish(vec3 q){
  vec3 p=q*6.2831853/ogSize; float x=p.x,y=p.y,z=p.z;
  if(ogKind==1) return .5+.5*sin(z);
  if(ogKind==2) return clamp(.5+(sin(x)*cos(y)+sin(y)*cos(z)+sin(z)*cos(x))/3.,0.,1.);
  if(ogKind==3) return 1.-clamp((cos(x)+cos(y)+cos(z))/1.8,0.,1.);
  if(ogKind==4) return abs(sin((x+y+z)/2.)*sin((x+y-z)/2.));
  float a=sin(1.7*x+1.3*sin(1.1*y+z))+sin(1.9*y+1.7*sin(1.3*z+x))+sin(2.3*z+1.1*sin(1.7*x+y));
  return clamp(.5+a/6.,0.,1.);
}`;

export type Shape = {
  count: number;
  /** Nine numbers per triangle, as in the STL. */
  pos: Float32Array;
  centre: Float32Array;
  normal: Float32Array;
  area: Float32Array;
  /** Rounded normals for showing it, per corner; real edges stay sharp. */
  smooth: Float32Array;
  /** The three triangles next to each triangle (-1 = none). */
  next: Int32Array;
  min: [number, number, number];
  max: [number, number, number];
};

/** Triangles, their neighbours and sizes. Points join when exactly equal, as in the STL. Tested. */
export function readShape(pos: Float32Array): Shape {
  const count = Math.floor(pos.length / 9);
  const centre = new Float32Array(count * 3);
  const normal = new Float32Array(count * 3);
  const area = new Float32Array(count);
  const next = new Int32Array(count * 3).fill(-1);
  const min: Shape["min"] = [Infinity, Infinity, Infinity];
  const max: Shape["max"] = [-Infinity, -Infinity, -Infinity];
  const bits = new Int32Array(pos.buffer, pos.byteOffset, count * 9);
  const cap = 2 ** Math.ceil(Math.log2(Math.max(16, count * 2)));
  const slot = new Int32Array(cap).fill(-1);
  const vert = new Int32Array(count * 3);
  let verts = 0;
  const first = new Int32Array(count * 3);
  for (let i = 0; i < count * 3; i++) {
    const a = bits[i * 3]!, b = bits[i * 3 + 1]!, c = bits[i * 3 + 2]!;
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) >>> 0;
    h = ((h ^ (h >>> 15)) >>> 0) & (cap - 1);
    for (;;) {
      const s = slot[h]!;
      if (s < 0) {
        slot[h] = verts;
        first[verts] = i;
        vert[i] = verts++;
        break;
      }
      const f = first[s]! * 3;
      if (bits[f] === a && bits[f + 1] === b && bits[f + 2] === c) {
        vert[i] = s;
        break;
      }
      h = (h + 1) & (cap - 1);
    }
    for (let k = 0; k < 3; k++) {
      const v = pos[i * 3 + k]!;
      if (v < min[k]!) min[k] = v;
      if (v > max[k]!) max[k] = v;
    }
  }
  const edges = new Map<number, number>();
  for (let t = 0; t < count; t++) {
    const p = t * 9;
    const ux = pos[p + 3]! - pos[p]!, uy = pos[p + 4]! - pos[p + 1]!, uz = pos[p + 5]! - pos[p + 2]!;
    const vx = pos[p + 6]! - pos[p]!, vy = pos[p + 7]! - pos[p + 1]!, vz = pos[p + 8]! - pos[p + 2]!;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    normal.set([nx / len, ny / len, nz / len], t * 3);
    area[t] = len / 2;
    for (let k = 0; k < 3; k++) {
      centre[t * 3 + k] = (pos[p + k]! + pos[p + 3 + k]! + pos[p + 6 + k]!) / 3;
      const a = vert[t * 3 + k]!, b = vert[t * 3 + ((k + 1) % 3)]!;
      const key = Math.min(a, b) * verts + Math.max(a, b);
      const other = edges.get(key);
      if (other === undefined) edges.set(key, t * 3 + k);
      else {
        next[t * 3 + k] = Math.floor(other / 3);
        next[other] = t;
        edges.delete(key);
      }
    }
  }
  const sum = new Float32Array(verts * 3);
  for (let i = 0; i < count * 3; i++) {
    const t = Math.floor(i / 3);
    for (let k = 0; k < 3; k++) sum[vert[i]! * 3 + k]! += normal[t * 3 + k]! * area[t]!;
  }
  const smooth = new Float32Array(count * 9);
  for (let i = 0; i < count * 3; i++) {
    const t = Math.floor(i / 3) * 3, v = vert[i]! * 3;
    const x = sum[v]!, y = sum[v + 1]!, z = sum[v + 2]!;
    const l = Math.hypot(x, y, z) || 1;
    const soft = (x * normal[t]! + y * normal[t + 1]! + z * normal[t + 2]!) / l > 0.85;
    smooth[i * 3] = soft ? x / l : normal[t]!;
    smooth[i * 3 + 1] = soft ? y / l : normal[t + 1]!;
    smooth[i * 3 + 2] = soft ? z / l : normal[t + 2]!;
  }
  return { count, pos, centre, normal, area, smooth, next, min, max };
}

/** One photo with its object cut out: `alpha` over 0 where the object is, `box` around it. */
export type PhotoView = { turn: Quarter; width: number; height: number; rgba: Uint8ClampedArray; box: { x: number; y: number; w: number; h: number } };

const DIR: XY[] = [[0, -1], [1, 0], [0, 1], [-1, 0]]; // where each photo was taken from; the photo's right is a quarter turn on

type Seen = { depth: Float32Array; w: number; h: number; k: number; x0: number; z0: number };

/** The model as that photo saw it: how near its surface is at every pixel. */
function look(s: Shape, turn: number, size: number): Seen {
  const right = DIR[(turn + 1) % 4]!, to = DIR[turn % 4]!;
  let x0 = Infinity, x1 = -Infinity;
  const { pos } = s;
  const n = s.count * 3;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3]! * right[0] + pos[i * 3 + 1]! * right[1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
  }
  const z0 = s.min[2], tall = s.max[2] - z0;
  const k = size / Math.max(x1 - x0, tall, 1e-6);
  const w = Math.max(1, Math.ceil((x1 - x0) * k)), h = Math.max(1, Math.ceil(tall * k));
  const depth = new Float32Array(w * h).fill(-Infinity);
  for (let t = 0; t < s.count; t++) {
    const p = t * 9;
    const X = [0, 0, 0], Y = [0, 0, 0], D = [0, 0, 0];
    for (let c = 0; c < 3; c++) {
      const a = pos[p + c * 3]!, b = pos[p + c * 3 + 1]!;
      X[c] = (a * right[0] + b * right[1] - x0) * k;
      Y[c] = (s.max[2] - pos[p + c * 3 + 2]!) * k;
      D[c] = a * to[0] + b * to[1];
    }
    const put = (x: number, y: number, d: number) => {
      const i = Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x));
      if (d > depth[i]!) depth[i] = d;
    };
    for (let c = 0; c < 3; c++) put(Math.floor(X[c]!), Math.floor(Y[c]!), D[c]!);
    const det = (X[1]! - X[0]!) * (Y[2]! - Y[0]!) - (X[2]! - X[0]!) * (Y[1]! - Y[0]!);
    if (Math.abs(det) < 1e-9) continue;
    const ax = Math.floor(Math.min(...X)), bx = Math.ceil(Math.max(...X));
    const ay = Math.floor(Math.min(...Y)), by = Math.ceil(Math.max(...Y));
    for (let y = ay; y <= by; y++)
      for (let x = ax; x <= bx; x++) {
        const qx = x + 0.5 - X[0]!, qy = y + 0.5 - Y[0]!;
        const u = (qx * (Y[2]! - Y[0]!) - (X[2]! - X[0]!) * qy) / det;
        const v = ((X[1]! - X[0]!) * qy - qx * (Y[1]! - Y[0]!)) / det;
        if (u >= 0 && v >= 0 && u + v <= 1) put(x, y, D[0]! + u * (D[1]! - D[0]!) + v * (D[2]! - D[0]!));
      }
  }
  return { depth, w, h, k, x0, z0 };
}

/** Triangles of a binary STL, in file order. Tested. */
export function readStl(buf: ArrayBuffer): Float32Array {
  const d = new DataView(buf);
  const n = buf.byteLength >= 84 ? d.getUint32(80, true) : 0;
  if (!n || buf.byteLength < 84 + n * 50) throw new Error("Not a 3D model");
  const out = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) out[t * 9 + k] = d.getFloat32(84 + t * 50 + 12 + k * 4, true);
  return out;
}

/**
 * Hold the model against the photos: which way it faces (the quarter turn whose outline fits best; a near tie keeps the
 * usual front) and how well the outlines match, 0 to 1. The best of several tries is picked with this. Tested.
 */
export function compareOutline(s: Shape, views: PhotoView[]): { front: Quarter; match: number } {
  const N = 48;
  const seen = [0, 1, 2, 3].map((q) => look(s, q, 96));
  const score = [0, 1, 2, 3].map((front) => {
    let sum = 0;
    for (const v of views) {
      const m = seen[(v.turn + front) % 4]!;
      let both = 0, any = 0;
      for (let y = 0; y < N; y++)
        for (let x = 0; x < N; x++) {
          const u = (x + 0.5) / N, w = (y + 0.5) / N;
          const a = m.depth[Math.floor(w * m.h) * m.w + Math.floor(u * m.w)]! > -Infinity;
          const b = v.rgba[(Math.floor(v.box.y + w * v.box.h) * v.width + Math.floor(v.box.x + u * v.box.w)) * 4 + 3]! > 127;
          if (a && b) both++;
          if (a || b) any++;
        }
      const ra = m.w / m.h, rb = v.box.w / v.box.h;
      sum += (both / Math.max(1, any)) * Math.min(ra / rb, rb / ra);
    }
    return sum / Math.max(1, views.length);
  });
  const best = score.indexOf(Math.max(...score));
  const front = (score[best]! - score[0]! > 0.03 ? best : 0) as Quarter;
  return { front, match: score[front]! };
}

/**
 * The photos' colours on the model, three numbers per triangle. Every triangle takes the photo that sees it straightest;
 * what no photo shows (hidden, or a side without a photo) takes the colour of the surface next to it. Tested.
 */
export function photoColours(s: Shape, views: PhotoView[], front: Quarter): Uint8Array {
  const out = new Uint8Array(s.count * 3);
  const best = new Float32Array(s.count); // how straight on it was seen
  const slack = Math.max(s.max[0] - s.min[0], s.max[1] - s.min[1], s.max[2] - s.min[2]) * 0.012;
  for (const v of views) {
    const turn = (v.turn + front) % 4;
    const m = look(s, turn, 400);
    const right = DIR[(turn + 1) % 4]!, to = DIR[turn]!;
    const rim = Math.max(1, Math.round(Math.max(v.box.w, v.box.h) * 0.012));
    for (let t = 0; t < s.count; t++) {
      const facing = s.normal[t * 3]! * to[0] + s.normal[t * 3 + 1]! * to[1];
      if (facing < 0.3 || facing <= best[t]!) continue;
      const a = s.centre[t * 3]!, b = s.centre[t * 3 + 1]!;
      const px = (a * right[0] + b * right[1] - m.x0) * m.k, py = (s.max[2] - s.centre[t * 3 + 2]!) * m.k;
      const at = Math.min(m.h - 1, Math.floor(py)) * m.w + Math.min(m.w - 1, Math.floor(px));
      if (a * to[0] + b * to[1] < m.depth[at]! - slack) continue; // something is in front of it
      const x = Math.min(v.width - 1, Math.floor(v.box.x + (px / m.w) * v.box.w));
      const y = Math.min(v.height - 1, Math.floor(v.box.y + (py / m.h) * v.box.h));
      const i = (y * v.width + x) * 4;
      // Well inside the object only: right at its edge the photo already mixes in the background.
      const solid = (dx: number, dy: number) => x + dx >= 0 && y + dy >= 0 && x + dx < v.width && y + dy < v.height && v.rgba[((y + dy) * v.width + x + dx) * 4 + 3]! > 200;
      if (!solid(0, 0) || !solid(-rim, 0) || !solid(rim, 0) || !solid(0, -rim) || !solid(0, rim)) continue;
      out[t * 3] = v.rgba[i]!;
      out[t * 3 + 1] = v.rgba[i + 1]!;
      out[t * 3 + 2] = v.rgba[i + 2]!;
      best[t] = facing;
    }
  }
  const queue = new Int32Array(s.count);
  let end = 0;
  const mean = [0, 0, 0];
  for (let t = 0; t < s.count; t++)
    if (best[t]! > 0) {
      queue[end++] = t;
      for (let c = 0; c < 3; c++) mean[c]! += out[t * 3 + c]!;
    }
  const known = end;
  // Spread over smooth surface first, round corners only for what's left: a side keeps its own colour up to its edge.
  for (const min of [0.75, -2])
    for (let i = 0; i < end; i++) {
      const t = queue[i]!;
      for (let e = 0; e < 3; e++) {
        const n = s.next[t * 3 + e]!;
        if (n < 0 || best[n]! > 0) continue;
        if (s.normal[t * 3]! * s.normal[n * 3]! + s.normal[t * 3 + 1]! * s.normal[n * 3 + 1]! + s.normal[t * 3 + 2]! * s.normal[n * 3 + 2]! < min) continue;
        best[n] = 1;
        for (let c = 0; c < 3; c++) out[n * 3 + c] = out[t * 3 + c]!;
        queue[end++] = n;
      }
    }
  if (known) for (let t = 0; t < s.count; t++) if (best[t]! <= 0) for (let c = 0; c < 3; c++) out[t * 3 + c] = mean[c]! / known;
  return out;
}

const lin = (c: number) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
/** Colours as the eye compares them (OKLab). */
export function lab(r: number, g: number, b: number): RGB {
  const R = lin(r), G = lin(g), B = lin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export const hex = (r: number, g: number, b: number) => "#" + [r, g, b].map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");
export const rgb = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;

const apart = (a: string, b: string) => {
  const x = lab(...rgb(a)), y = lab(...rgb(b));
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};
/** The colour in the list most like this one, and the one that stands out most from it. */
export const nearestIn = (palette: string[], c: string) => palette.reduce((bi, p, i) => (apart(p, c) < apart(palette[bi]!, c) ? i : bi), 0);
export const furthestIn = (palette: string[], c: string) => palette.reduce((bi, p, i) => (apart(p, c) > apart(palette[bi]!, c) ? i : bi), 0);

/** Boil the photo colours down to a few filaments (k-means by eye distance, shadows count less). Tested. */
export function pickColours(s: Shape, colours: Uint8Array, want: number): { palette: string[]; paint: Uint8Array } {
  // Group into 32768 bins first: quick on any phone.
  const sum = new Map<number, number[]>();
  for (let t = 0; t < s.count; t++) {
    const r = colours[t * 3]!, g = colours[t * 3 + 1]!, b = colours[t * 3 + 2]!, a = s.area[t]!;
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const e = sum.get(key);
    if (e) (e[0]! += r * a), (e[1]! += g * a), (e[2]! += b * a), (e[3]! += a);
    else sum.set(key, [r * a, g * a, b * a, a]);
  }
  const bins = [...sum].map(([key, e]) => {
    const w = e[3] || 1e-9;
    const c: RGB = [e[0]! / w, e[1]! / w, e[2]! / w];
    const l = lab(...c);
    return { key, c, w, l: [l[0] * 0.6, l[1], l[2]] as RGB };
  });
  const far = (a: RGB, b: RGB) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  const biggest = bins.reduce((a, b) => (b.w > a.w ? b : a));
  let mid: RGB[] = [biggest.l];
  while (mid.length < Math.min(want, bins.length)) {
    let top = bins[0]!, score = -1;
    for (const b of bins) {
      const d = Math.min(...mid.map((m) => far(m, b.l))) * Math.sqrt(b.w);
      if (d > score) (score = d), (top = b);
    }
    if (score <= 1e-7) break;
    mid.push(top.l);
  }
  const near = (l: RGB) => mid.reduce((bi, m, i) => (far(m, l) < far(mid[bi]!, l) ? i : bi), 0);
  for (let step = 0; step < 12; step++) {
    const acc = mid.map(() => [0, 0, 0, 0]);
    for (const b of bins) {
      const a = acc[near(b.l)]!;
      for (let k = 0; k < 3; k++) a[k]! += b.l[k]! * b.w;
      a[3]! += b.w;
    }
    mid = mid.map((m, i) => (acc[i]![3] ? ([0, 1, 2].map((k) => acc[i]![k]! / acc[i]![3]!) as RGB) : m));
  }
  const total = mid.map(() => [0, 0, 0, 0]);
  const of = new Map<number, number>();
  for (const b of bins) {
    const i = near(b.l);
    of.set(b.key, i);
    for (let k = 0; k < 3; k++) total[i]![k]! += b.c[k]! * b.w;
    total[i]![3]! += b.w;
  }
  const order = total.map((_, i) => i).filter((i) => total[i]![3]! > 0).sort((a, b) => total[b]![3]! - total[a]![3]!);
  const rank = new Map(order.map((i, r) => [i, r]));
  const paint = new Uint8Array(s.count);
  for (let t = 0; t < s.count; t++) paint[t] = rank.get(of.get(((colours[t * 3]! >> 3) << 10) | ((colours[t * 3 + 1]! >> 3) << 5) | (colours[t * 3 + 2]! >> 3))!)!;
  return { palette: order.map((i) => hex(total[i]![0]! / total[i]![3]!, total[i]![1]! / total[i]![3]!, total[i]![2]! / total[i]![3]!)), paint: tidy(s, paint) };
}

/** Clean edges and no specks a nozzle can't print: spots under `speck` mm² join the colour around them. Tested. */
export function tidy(s: Shape, paint: Uint8Array, speck = 2.5): Uint8Array {
  let cur = paint.slice();
  for (let pass = 0; pass < 3; pass++) {
    const was = cur;
    cur = was.slice();
    for (let t = 0; t < s.count; t++) {
      const [a, b, c] = [0, 1, 2].map((e) => (s.next[t * 3 + e]! < 0 ? -1 : was[s.next[t * 3 + e]!]!));
      const two = a === b || a === c ? a! : b === c ? b! : -1;
      if (two >= 0) cur[t] = two;
    }
  }
  const done = new Uint8Array(s.count);
  const list = new Int32Array(s.count);
  for (let t0 = 0; t0 < s.count; t0++) {
    if (done[t0]) continue;
    const c = cur[t0]!;
    let end = 0, size = 0;
    list[end++] = t0;
    done[t0] = 1;
    const around = new Map<number, number>();
    for (let i = 0; i < end; i++) {
      const t = list[i]!;
      size += s.area[t]!;
      for (let e = 0; e < 3; e++) {
        const n = s.next[t * 3 + e]!;
        if (n < 0) continue;
        if (cur[n] !== c) around.set(cur[n]!, (around.get(cur[n]!) ?? 0) + 1);
        else if (!done[n]) (done[n] = 1), (list[end++] = n);
      }
    }
    if (size < speck && around.size) {
      const to = [...around].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
      for (let i = 0; i < end; i++) cur[list[i]!] = to;
    }
  }
  return cur;
}

/** Paint a round dab: triangles near the point that face the same way, so the far side of a thin part stays clean. */
export function dab(s: Shape, paint: Uint8Array, at: ArrayLike<number>, face: number, radius: number, colour: number): boolean {
  const nx = s.normal[face * 3]!, ny = s.normal[face * 3 + 1]!, nz = s.normal[face * 3 + 2]!;
  let changed = false;
  for (let t = 0; t < s.count; t++) {
    const dx = s.centre[t * 3]! - at[0]!, dy = s.centre[t * 3 + 1]! - at[1]!, dz = s.centre[t * 3 + 2]! - at[2]!;
    if (dx * dx + dy * dy + dz * dz > radius * radius || paint[t] === colour) continue;
    if (s.normal[t * 3]! * nx + s.normal[t * 3 + 1]! * ny + s.normal[t * 3 + 2]! * nz < -0.1) continue;
    paint[t] = colour;
    changed = true;
  }
  if (paint[face] !== colour) (paint[face] = colour), (changed = true);
  return changed;
}

/** Fill one part: spreads over the same colour and stops at folds sharper than `angle` degrees (180 = only at other colours). Tested. */
export function fillArea(s: Shape, paint: Uint8Array, face: number, colour: number, angle: number): boolean {
  const from = paint[face]!;
  if (from === colour) return false;
  const min = Math.cos((angle * Math.PI) / 180);
  const list = [face];
  paint[face] = colour;
  while (list.length) {
    const t = list.pop()!;
    for (let e = 0; e < 3; e++) {
      const n = s.next[t * 3 + e]!;
      if (n < 0 || paint[n] !== from) continue;
      const dot = s.normal[t * 3]! * s.normal[n * 3]! + s.normal[t * 3 + 1]! * s.normal[n * 3 + 1]! + s.normal[t * 3 + 2]! * s.normal[n * 3 + 2]!;
      if (dot < min) continue;
      paint[n] = colour;
      list.push(n);
    }
  }
  return true;
}

/** Everything in one colour becomes another. */
export const swapColour = (paint: Uint8Array, from: number, to: number) => paint.map((c) => (c === from ? to : c));

/** Take a colour out of the list; what wore it wears `to` (its number in the old list). Tested. */
export function dropColour(palette: string[], paint: Uint8Array, gone: number, to: number): { palette: string[]; paint: Uint8Array } {
  const move = (c: number) => ((c = c === gone ? to : c), c > gone ? c - 1 : c);
  return { palette: palette.filter((_, i) => i !== gone), paint: paint.map(move) };
}

export type BaseShapeOut = { outline: XY[]; top: XY[]; label: XY | null; size: XY };

/** The base under the model, with room for a name of `label` (width, height) mm in front of it. Rounded or straight, always convex. Tested. */
export function baseOutline(s: Shape, b: Pick<BaseSettings, "shape" | "margin" | "bevel">, front: Quarter, label: XY | null): BaseShapeOut {
  const cos = [1, 0, -1, 0][front]!, sin = [0, 1, 0, -1][front]!;
  const world = (x: number, y: number): XY => [x * cos - y * sin, x * sin + y * cos];
  // The model's footprint, seen from its front.
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  const pts: XY[] = [];
  for (let i = 0; i < s.count * 3; i++) {
    const a = s.pos[i * 3]!, c = s.pos[i * 3 + 1]!;
    const x = a * cos + c * sin, y = -a * sin + c * cos;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    pts.push([x, y]);
  }
  let at: XY | null = null;
  if (label) {
    const cx = (x0 + x1) / 2;
    at = [cx, y0 - 1.5 - label[1] / 2];
    pts.push([cx - label[0] / 2, at[1] - label[1] / 2], [cx + label[0] / 2, at[1] - label[1] / 2], [cx - label[0] / 2, at[1] + label[1] / 2], [cx + label[0] / 2, at[1] + label[1] / 2]);
    x0 = Math.min(x0, cx - label[0] / 2);
    x1 = Math.max(x1, cx + label[0] / 2);
    y0 = at[1] - label[1] / 2;
  }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const m = Math.max(b.margin, -Math.min(x1 - x0, y1 - y0) * 0.4) + (label ? b.bevel : 0);
  const ring = (inset: number): XY[] => {
    const out: XY[] = [];
    if (b.shape === "square") {
      const hx = (x1 - x0) / 2 + m - inset, hy = (y1 - y0) / 2 + m - inset;
      const r = Math.max(0.2, Math.min(4 - inset, hx, hy));
      for (const [qx, qy, a0] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]] as const)
        for (let i = 0; i <= 6; i++) {
          const a = ((a0 + i / 6) * Math.PI) / 2;
          out.push(world(cx + qx * (hx - r) + r * Math.cos(a), cy + qy * (hy - r) + r * Math.sin(a)));
        }
      return out;
    }
    const far = Math.sqrt(pts.reduce((d, p) => Math.max(d, (p[0] - cx) ** 2 + (p[1] - cy) ** 2), 0));
    const n = b.shape === "hex" ? 6 : 96;
    const R = Math.max(3, far + m - inset) / (n === 6 ? Math.cos(Math.PI / 6) : 1);
    for (let i = 0; i < n; i++) out.push(world(cx + R * Math.cos((i / n) * 2 * Math.PI), cy + R * Math.sin((i / n) * 2 * Math.PI)));
    return out;
  };
  const outline = ring(0);
  const xs = outline.map((p) => p[0]), ys = outline.map((p) => p[1]);
  return { outline, top: ring(b.bevel), label: at && world(...at), size: [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)] };
}

/** Turn the letters with the model and put them in place. */
export function placeLetters(polys: XY[][], at: XY, front: Quarter): XY[][] {
  const cos = [1, 0, -1, 0][front]!, sin = [0, 1, 0, -1][front]!;
  return polys.map((p) => p.map(([x, y]) => [at[0] + x * cos - y * sin, at[1] + x * sin + y * cos]));
}

export async function packPaint(paint: Uint8Array): Promise<string> {
  const z = new Uint8Array(await new Response(new Response(paint as BodyInit).body!.pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  let s = "";
  for (let i = 0; i < z.length; i += 8192) s += String.fromCharCode(...z.subarray(i, i + 8192));
  return btoa(s);
}

export type StyleBody = {
  from: string;
  palette: string[];
  paint?: string;
  base?: { outline: XY[]; top: XY[]; thickness: number; bevel: number; colour: number };
  text?: { polys: XY[][]; rise: number; colour: number };
  finish?: Finish;
};
