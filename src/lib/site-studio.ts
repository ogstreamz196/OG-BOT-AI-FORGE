/** Makes a site's pictures and clips on the RTX 5080: each one is a normal job in the queue (site-manager.ts orders them). */
import { watchRender } from "./comfy-progress";
import { driveLink, peerFetch, prepareEngine, setGpuBusy } from "./drive-link";
import { gallery } from "./gallery";
import { fetchInventory, planEngines, queueComfy, randomSeed, txt2imgWorkflow, viewUrl, type GenOpts } from "./image-gen";
import { newJobId } from "./jobs";
import { CLIP_SECONDS, comfyOf, filmBody, filmState, loadMedia, makerOf, startFilm } from "./media-gen";
import { sizeOf, type Slot } from "./site-media";

/** Kept small so the project still fits in the browser and opens fast on a phone. */
const PICTURE_CHARS = 190_000;
const CLIP_CHARS = 2_600_000;

const asUrl = (b: Blob) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => no(new Error("The file couldn't be read."));
    r.readAsDataURL(b);
  });

/** The finished picture as a small JPEG. */
async function shrink(b: Blob, wide: boolean): Promise<string> {
  const img = await createImageBitmap(b);
  let out = "";
  for (const [side, q] of [[wide ? 1344 : 960, 0.84], [wide ? 1200 : 900, 0.74], [900, 0.62]] as const) {
    const k = Math.min(1, side / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    out = c.toDataURL("image/jpeg", q);
    if (out.length <= PICTURE_CHARS) break;
  }
  img.close();
  return out;
}

export type Made = { made: Slot[]; left: Slot[]; why: string };

/**
 * Make everything in `slots`, one after the other; `place` gets each as it's finished. A failure leaves that one waiting and
 * carries on with the rest.
 */
export async function makeMedia(slots: Slot[], o: { chat: string; signal: AbortSignal; say: (t: string) => void; place: (slot: Slot, url: string) => void }): Promise<Made> {
  const peer = makerOf(driveLink.get().peers);
  if (!peer) return { made: [], left: slots, why: "the Pocket 4 with the RTX 5080 isn't on." };
  const comfy = comfyOf(peer);
  const left: Slot[] = [];
  const made: Slot[] = [];
  let why = "";
  setGpuBusy(true);
  try {
    await prepareEngine("image");
    const inv = await fetchInventory(comfy);
    const engine = planEngines(inv, { beast: true, vramGb: 16 })[0];
    for (const [i, slot] of slots.entries()) {
      if (o.signal.aborted) {
        left.push(slot);
        continue;
      }
      const at = slots.length > 1 ? ` ${i + 1} of ${slots.length}` : "";
      try {
        if (slot.kind === "video") {
          o.say(`Making the video (about 2 minutes)`);
          const id = newJobId();
          await startFilm(peer, filmBody({ id, title: slot.alt || slot.prompt, chat: o.chat, engine: "wan22", shape: slot.shape, sharp: false, cut: CLIP_SECONDS, shots: [{ prompt: slot.prompt }], seed: randomSeed() % 2 ** 32 }));
          let film = await filmState(peer, id);
          for (const end = Date.now() + 20 * 60_000; film.state === "running" && Date.now() < end; film = await filmState(peer, id).catch(() => film)) {
            if (o.signal.aborted) {
              await peerFetch(peer, "/og/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stop: id }) }).catch(() => null);
              throw new Error("it was stopped.");
            }
            await new Promise((r) => setTimeout(r, 4000));
          }
          if (!film.file) throw new Error(film.error || "the video wasn't finished in time.");
          const url = await asUrl(await loadMedia(film.file));
          if (url.length > CLIP_CHARS) throw new Error("the video came out too big for the page. It's in your gallery.");
          o.place(slot, url);
        } else {
          if (!engine) throw new Error("no image model is installed on the Pocket 4.");
          const [width, height] = sizeOf(slot.shape);
          const opts: GenOpts = {
            prompt: slot.prompt, styleId: "none", negative: "text, watermark, logo, blurry, deformed", width, height, steps: engine.steps, cfg: engine.cfg, sampler: engine.sampler, scheduler: engine.scheduler,
            seed: randomSeed(), batch: 1, arch: engine.arch, ...(engine.checkpoint ? { checkpoint: engine.checkpoint } : {}), ...(engine.flux ? { flux: engine.flux } : {}), ...(engine.zimage ? { zimage: engine.zimage } : {}), ...(engine.weightDtype ? { weightDtype: engine.weightDtype } : {}),
          };
          const graph = txt2imgWorkflow(opts);
          o.say(`Making picture${at}`);
          const q = await queueComfy(comfy, graph, { id: newJobId(), kind: "image", title: slot.alt || slot.prompt, chat: o.chat });
          if (!q.ok || !q.promptId) throw new Error(q.message || "ComfyUI didn't take the job.");
          const r = await watchRender(comfy, q.promptId, { graph, signal: o.signal, driveBase: peer.base, onStatus: (s) => o.say(`Making picture${at} · ${s.text}`) });
          const img = r.images[0];
          if (!img) throw new Error(r.cancelled ? "it was stopped." : r.error || "no picture came back.");
          const file = await fetch(viewUrl(comfy, img));
          if (!file.ok) throw new Error("the finished picture couldn't be fetched.");
          o.place(slot, await shrink(await file.blob(), slot.shape === "wide"));
          gallery.add([{ kind: "image", url: viewUrl(comfy, img), img, prompt: opts.prompt, seed: opts.seed, opts }]);
        }
        made.push(slot);
      } catch (e) {
        left.push(slot);
        why ||= e instanceof Error ? e.message : "it didn't work.";
      }
    }
  } catch (e) {
    return { made, left: slots.filter((x) => !made.includes(x)), why: e instanceof Error ? `the image engine didn't answer (${e.message}).` : "the image engine didn't answer." };
  } finally {
    setGpuBusy(false);
    void prepareEngine("chat"); // the writing model comes back for the next request
  }
  return { made, left, why: why.replace(/([^.])$/, "$1.") };
}
