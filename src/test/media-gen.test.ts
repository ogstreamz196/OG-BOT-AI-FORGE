import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clipCount, clipGraph, DEFAULT_SECONDS, filmBody, filmTime, MAX_CLIPS, nearest, packNote, paceKey, plainShots, secondsIn, shotsFrom, SONG_LENGTHS, songGraph, songStyle, VIDEO_LENGTHS, type MediaStatus,
} from "@/lib/media-gen";
import { parseHistoryImages } from "@/lib/image-gen";
import { videoTool } from "@/lib/create-chat";

afterEach(() => vi.unstubAllGlobals());
const pack = (ready: boolean, wanted = true) => ({ ready, wanted, gb: 40 });
const media = (o: Partial<MediaStatus> = {}): MediaStatus => ({ comfy: true, comfy_version: "0.50.0", packs: { song: pack(true), video: pack(true), sound: pack(false, false) }, ...o }) as MediaStatus;
const base = { id: "film-0001", title: "Fox", chat: "c1", engine: "wan22" as const, shape: "wide" as const, sharp: false, cut: 5, seed: 7 };

describe("lengths", () => {
  it("a minute and a half is the default, with longer ones on offer", () => {
    expect(DEFAULT_SECONDS).toBe(90);
    expect(clipCount(90, 5)).toBe(18);
    expect(VIDEO_LENGTHS).toContain(60);
    expect(Math.max(...VIDEO_LENGTHS)).toBeGreaterThan(90);
    expect(clipCount(90, 5, true)).toBe(9);
    expect(clipCount(6000, 5)).toBe(MAX_CLIPS);
  });
  it("reads the length out of the words", () => {
    expect(secondsIn("a 60-second video of a fox")).toBe(60);
    expect(secondsIn("a 2 minute song")).toBe(120);
    expect(secondsIn("1.5 min video")).toBe(90);
    expect(secondsIn("a fox")).toBeNull();
    expect(nearest(SONG_LENGTHS, 91)).toBe(90);
  });
});

describe("the film the Pocket 4 gets", () => {
  it("different shots each get their own first picture", () => {
    const f = filmBody({ ...base, shots: shotsFrom([{ diffusion_prompt: "a" }, { diffusion_prompt: "b" }] as never), song: { filename: "s.mp3", subfolder: "audio", type: "output" } });
    expect(f.scenes).toHaveLength(2);
    expect(f.scenes.every((s) => s.picture && !s.follow)).toBe(true);
    expect(JSON.stringify(f.scenes[0]!.clip)).toContain("{{picture}}");
    expect(f.song?.filename).toBe("s.mp3");
    expect(f.pace).toBe(paceKey("wan22", 832, 480, 5));
  });
  it("one long shot starts once and carries on", () => {
    const f = filmBody({ ...base, shots: plainShots("a fox", 3), oneShot: true, photo: "me.png" });
    expect(f.scenes[0]!.picture).toBeFalsy();
    expect(JSON.stringify(f.scenes[0]!.clip)).toContain("me.png");
    expect(f.scenes.slice(1).every((s) => s.follow && !s.picture)).toBe(true);
  });
  it("Wan makes 81 frames at 16 a second, the count it was trained on", () => {
    expect(JSON.stringify(clipGraph("wan22", { prompt: "a fox", width: 832, height: 480, seconds: 5, seed: 1, prefix: "x", image: "a.png" }))).toContain('"length":81');
  });
});

describe("songs", () => {
  it("sends the lyrics, the sound and the length", () => {
    const g = JSON.stringify(songGraph({ style: "pop, 118 BPM", lyrics: "[Verse]\nhello", seconds: 90, seed: 3 }));
    expect(g).toContain("hello");
    expect(g).toContain("118 BPM");
    expect(g).toContain("90");
  });
  it("an instrumental says so", () => expect(songStyle({ style: "House", language: "English", instrumental: true }).toLowerCase()).toContain("instrumental"));
  it("finds a finished song and a finished video in ComfyUI's answer", () => {
    const h = { p1: { outputs: { "9": { audio: [{ filename: "s.mp3", subfolder: "audio", type: "output" }] }, "10": { images: [{ filename: "v.mp4", subfolder: "", type: "output" }], animated: [true] } } } };
    expect(parseHistoryImages(h, "p1").map((f) => f.filename)).toEqual(["s.mp3", "v.mp4"]);
  });
});

describe("what's in the way, and how long", () => {
  it("says what's missing", () => {
    expect(packNote(media(), "video")).toBeNull();
    expect(packNote("old-kit", "song")).toBeTruthy();
    expect(packNote(media(), "sound")).toMatch(/40/);
  });
  it("only gives a time once this card has been measured", () => {
    const k = paceKey("wan22", 832, 480, 5);
    expect(filmTime(media(), k, 18)).toBeNull();
    expect(filmTime(media({ pace: { [k]: 60 } }), k, 18)).toMatch(/min/);
  });
  it("a video with a song goes to Music Video Studio, any other to Video Studio", () => {
    expect(videoTool("a music video about summer")).toBe("musicvideo");
    expect(videoTool("a fox running in the snow")).toBe("video");
  });
});
