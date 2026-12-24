import { describe, expect, it } from "vitest";
import { insideBars, zoomTo } from "@/lib/photo-tidy";

const pic = (width: number, height: number, f: (x: number, y: number) => number[]) => {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) data.set([...f(i % width, Math.floor(i / width)), 255], i * 4);
  return { data, width, height };
};
const noise = (x: number, y: number) => [90 + ((x * 7 + y * 13) % 120), 80 + ((x * 5) % 90), 70 + ((y * 3) % 90)];

describe("photos are tidied before a 3D print", () => {
  it("finds the photo inside a phone screenshot, clock and all", () => {
    const r = insideBars(pic(300, 650, (x, y) => (y >= 253 && y < 398 ? noise(x, y) : y > 10 && y < 22 && x < 60 && x % 3 ? [230, 230, 230] : [0, 0, 0])));
    expect(Math.abs(r.y - 253)).toBeLessThan(5);
    expect(Math.abs(r.h - 145)).toBeLessThan(7);
    expect([r.x, r.w]).toEqual([0, 300]);
  });
  it("leaves real photos alone", () => {
    const whole = { x: 0, y: 0, w: 300, h: 200 };
    expect(insideBars(pic(300, 200, noise))).toEqual(whole);
    expect(insideBars(pic(300, 200, (x, y) => (Math.hypot((x - 150) / 1.5, y - 100) < 80 ? noise(x, y) : [255, 255, 255])))).toEqual(whole);
    expect(insideBars(pic(300, 200, (x, y) => (y > 60 && y < 160 && x > 15 && x < 285 ? noise(x, y) : [205, 205, 205])))).toEqual(whole);
    expect(insideBars(pic(300, 200, () => [0, 0, 0]))).toEqual(whole);
  });
  it("zooms in on the object, unless it already fills the photo", () => {
    expect(zoomTo([337, 236, 881, 936], 1080, 520)).toEqual({ x: 329, y: 87, w: 658, h: 433 });
    expect(zoomTo([20, 20, 980, 980], 1000, 1000)).toBeNull();
    expect(zoomTo([500, 500, 520, 520], 1000, 1000)).toBeNull();
    expect(zoomTo(null, 1000, 1000)).toBeNull();
    expect(zoomTo([0, 0, 5000, 10], 1000, 1000)).toBeNull();
  });
});
