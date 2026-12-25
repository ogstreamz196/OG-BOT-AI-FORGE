import { describe, expect, it } from "vitest";
import { buildJob } from "../../scripts/forge-video-job";

// Kit 1.9.50 video job inbox: a cloud Claude builds the job with the studio's own graphs (scripts/og_queue.py checks it).
describe("forge video job", () => {
  const spec = {
    name: "car-challenge", title: "Car", engine: "wan22" as const, shape: "wide" as const, seconds: 5, seed: 1,
    scenes: [{ picture: "a.png", prompt: "the model on a shelf" }, { picture: "b.png", prompt: "the model in a case" }],
  };
  it("each scene starts from its own picture", () => {
    const job = buildJob(spec, "abc123");
    expect(job.pictures).toEqual(["og-video-abc123-1.png", "og-video-abc123-2.png"]);
    job.film.scenes.forEach((s, i) => {
      const loads = Object.values(s.clip).filter((n) => n.class_type === "LoadImage").map((n) => n.inputs["image"]);
      expect(loads).toEqual([job.pictures[i]]);
      expect(JSON.stringify(s.clip)).not.toContain("{{picture}}");
    });
    expect(job.film.cut).toBe(5);
    expect(job.film.pace).toMatch(/^wan22-/);
  });
  it("refuses a bad name or engine", () => {
    expect(() => buildJob({ ...spec, name: "../x" }, "abc123")).toThrow();
    expect(() => buildJob({ ...spec, engine: "sora" as never }, "abc123")).toThrow();
  });
});
