import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Download, ImagePlus, Loader2, OctagonX, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { prepareEngine, setGpuBusy, useDriveLink } from "@/lib/drive-link";
import { cancelRender } from "@/lib/comfy-progress";
import { queueComfy, randomSeed, viewUrl } from "@/lib/image-gen";
import { supabase } from "@/lib/supabase";
import {
  checkModel,
  comfyCanPrint,
  cutoutWorkflow,
  frameViews,
  getSetup,
  maskBox,
  meshyModel,
  MESHY_CREDITS,
  nodeFiles,
  outOfMemory,
  PRINTERS,
  printFile,
  shapeWorkflow,
  startSetup,
  touchesEdge,
  VIEWS,
  waitComfy,
  type Box,
  type OutFile,
  type PrinterId,
  type PrintReport,
  type PrintSetup,
  type ViewId,
} from "@/lib/print3d";
import { beastVerified } from "./BeastMode";
import { Btn, inputCls, Panel } from "./ui";

const ModelView = lazy(() => import("./ModelView"));

type Photo = { canvas: HTMLCanvasElement; url: string };
type Photos = Partial<Record<ViewId, Photo>>;
type Model = { comfy: OutFile } | { url: string };
type Result = { id: string; report: PrintReport; preview: Blob | null; by: "gpu" | "meshy" };

async function loadPhoto(file: Blob, max = 2048): Promise<Photo> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * s);
  canvas.height = Math.round(bmp.height * s);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return { canvas, url: canvas.toDataURL("image/jpeg", 0.8) };
}

async function upload(comfy: string, canvas: HTMLCanvasElement, name: string): Promise<string> {
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
  if (!blob) throw new Error("That photo couldn't be read.");
  const form = new FormData();
  form.append("image", blob, name);
  form.append("overwrite", "true");
  const r = await fetch(`${comfy}/upload/image`, { method: "POST", body: form });
  if (!r.ok) throw new Error("The photo didn't reach the graphics card's computer. Try again.");
  const d = (await r.json()) as { name: string; subfolder?: string };
  return d.subfolder ? `${d.subfolder}/${d.name}` : d.name;
}

/** Cut the object out of its photo and place it on black, framed for Pixal3D. */
function cutOut(photo: HTMLCanvasElement, mask: HTMLCanvasElement, f: { scale: number; dx: number; dy: number }): HTMLCanvasElement {
  const cut = document.createElement("canvas");
  cut.width = photo.width;
  cut.height = photo.height;
  const c = cut.getContext("2d")!;
  c.drawImage(photo, 0, 0);
  const px = c.getImageData(0, 0, cut.width, cut.height);
  const m = mask.getContext("2d")!.getImageData(0, 0, cut.width, cut.height).data;
  for (let i = 0; i < m.length; i += 4) px.data[i + 3] = m[i]!;
  c.putImageData(px, 0, 0);
  const out = document.createElement("canvas");
  out.width = out.height = 1024;
  const o = out.getContext("2d")!;
  o.fillStyle = "#000";
  o.fillRect(0, 0, 1024, 1024);
  o.imageSmoothingQuality = "high";
  o.drawImage(cut, f.dx, f.dy, cut.width * f.scale, cut.height * f.scale);
  return out;
}

export function Print3D() {
  const link = useDriveLink();
  const beast = beastVerified(link);
  const base = beast ? (link.base ?? null) : null;
  const [setup, setSetup] = useState<PrintSetup | null>(null);
  const [setupErr, setSetupErr] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Photos>({});
  const [height, setHeight] = useState("100");
  const [printer, setPrinter] = useState<PrinterId>("fdm");
  const [step, setStep] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warn, setWarn] = useState<string[]>([]);
  const [model, setModel] = useState<{ m: Model; by: "gpu" | "meshy" } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [askMeshy, setAskMeshy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const refresh = useCallback(async () => {
    if (!base) return;
    try {
      setSetup(await getSetup(base));
      setSetupErr(null);
    } catch (e) {
      setSetupErr((e as Error).message);
    }
  }, [base]);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), setup?.setting_up ? 2000 : 15_000);
    return () => clearInterval(t);
  }, [refresh, setup?.setting_up]);

  const used = VIEWS.filter((v) => photos[v.id]);
  const mm = Number(height);
  const sizeOk = Number.isFinite(mm) && mm >= 5 && mm <= 1000;
  const busy = step !== null;

  const run = async (job: (signal: AbortSignal) => Promise<void>) => {
    const ac = new AbortController();
    abort.current = ac;
    setError(null);
    setResult(null);
    try {
      await job(ac.signal);
    } catch (e) {
      if (!ac.signal.aborted) setError((e as Error).message);
    } finally {
      setStep(null);
    }
  };

  const check = async (m: Model, by: "gpu" | "meshy", signal: AbortSignal) => {
    setStep("Checking and repairing");
    const r = await checkModel(base!, m, mm, printer, setStep, signal);
    const preview = r.report.ok ? await printFile(base!, r.id, "preview.stl").catch(() => null) : null;
    setResult({ ...r, preview, by });
  };

  const comfyRun = async (graph: Record<string, unknown>, label: string, signal: AbortSignal) => {
    const comfy = `${base}/comfy`;
    const q = await queueComfy(comfy, graph);
    if (!q.ok || !q.promptId) throw new Error(q.message);
    const t0 = Date.now();
    try {
      const r = await waitComfy(comfy, q.promptId, () => setStep(`${label} · ${Math.round((Date.now() - t0) / 1000)} s`), signal);
      return { ...r, id: q.promptId };
    } catch (e) {
      if (signal.aborted) await cancelRender(comfy, q.promptId);
      throw e;
    }
  };

  const makeOnGpu = () =>
    run(async (signal) => {
      const comfy = `${base}/comfy`;
      setGpuBusy(true);
      setModel(null);
      setWarn([]);
      try {
        setStep("Getting the graphics card ready");
        prepareEngine("image");
        const info = await fetch(`${comfy}/object_info`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
        if (!info) throw new Error("ComfyUI isn't answering yet. Give it a minute after docking, then try again.");
        if (!comfyCanPrint(info)) throw new Error("ComfyUI on the laptop is too old for this. In its ComfyUI_windows_portable\\update folder, run update_comfyui.bat, then try again.");
        const stamp = Date.now().toString(36);
        const files = [];
        for (const v of used) files.push(await upload(comfy, photos[v.id]!.canvas, `og-print-${stamp}-${v.id}.png`));

        const cut = await comfyRun(cutoutWorkflow(files), "Finding the object in your photos", signal);
        if (cut.error) throw new Error(cut.error);
        const masks: HTMLCanvasElement[] = [];
        const boxes: Box[] = [];
        const notes: string[] = [];
        for (const [i, v] of used.entries()) {
          const f = nodeFiles(cut.history, cut.id, `mask${i}`)[0];
          const blob = f && (await fetch(viewUrl(comfy, f)).then((r) => (r.ok ? r.blob() : null)));
          if (!blob) throw new Error("The cut-out didn't come back from ComfyUI. Try again.");
          const photo = photos[v.id]!.canvas;
          const bmp = await createImageBitmap(blob);
          const m = document.createElement("canvas");
          m.width = photo.width;
          m.height = photo.height;
          const mc = m.getContext("2d", { willReadFrequently: true })!;
          mc.drawImage(bmp, 0, 0, m.width, m.height);
          bmp.close();
          const box = maskBox(mc.getImageData(0, 0, m.width, m.height).data, m.width, m.height);
          if (!box) throw new Error(`The object doesn't stand out in the ${v.label.toLowerCase()} photo. Use a plain background and fill the frame with it.`);
          if (touchesEdge(box, m.width, m.height)) notes.push(`The object reaches the edge of the ${v.label.toLowerCase()} photo, so that part may come out cut off.`);
          masks.push(m);
          boxes.push(box);
        }
        setWarn(notes);
        const frames = frameViews(boxes);
        const views = [];
        for (const [i, v] of used.entries())
          views.push({ id: v.id, file: await upload(comfy, cutOut(photos[v.id]!.canvas, masks[i]!, frames[i]!), `og-print-${stamp}-${v.id}-cut.png`) });

        const seed = randomSeed();
        let made = await comfyRun(shapeWorkflow(views, seed), "Building the shape", signal);
        if (made.error && outOfMemory(made.error)) {
          notes.push("The card ran out of memory at full detail, so this one was made at medium detail.");
          setWarn([...notes]);
          made = await comfyRun(shapeWorkflow(views, seed, 1024), "Building the shape at medium detail", signal);
        }
        if (made.error) throw new Error(made.error);
        const glb = nodeFiles(made.history, made.id, "save")[0];
        if (!glb) throw new Error("ComfyUI finished without a model. Try again.");
        setModel({ m: { comfy: glb }, by: "gpu" });
        await check({ comfy: glb }, "gpu", signal);
      } finally {
        setGpuBusy(false);
      }
    });

  const makeWithMeshy = () =>
    run(async (signal) => {
      setAskMeshy(false);
      setModel(null);
      setWarn([]);
      const token = (await supabase?.auth.getSession())?.data.session?.access_token;
      if (!token) throw new Error("Meshy needs your D.EV Google sign-in.");
      setStep("Sending the photos to Meshy");
      const images = used.map((v) => photos[v.id]!.canvas.toDataURL("image/jpeg", 0.92));
      const url = await meshyModel(token, images, (p) => setStep(`Meshy is building it · ${p}%`), signal);
      setModel({ m: { url }, by: "meshy" });
      await check({ url }, "meshy", signal);
    });

  const save = async (name: "model.stl" | "model.3mf") => {
    if (!result || !base) return;
    setSaving(name);
    try {
      const url = URL.createObjectURL(await printFile(base, result.id, name));
      const a = document.createElement("a");
      a.href = url;
      a.download = `og-print-${result.id}${name.slice(5)}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(null);
    }
  };

  if (!beast)
    return (
      <Panel title="Print 3D">
        <p className="text-sm text-foreground">Print 3D runs in beast mode only.</p>
        <p className="mt-1 text-sm text-muted-foreground">Dock the Pocket 4 into the RTX 5080. This screen opens by itself when the badge turns gold.</p>
      </Panel>
    );

  const ready = setup?.comfy && setup.models;
  const p = setup?.progress;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      {!ready && (
        <Panel title="One-time setup">
          {setupErr ? (
            <p className="text-sm text-destructive">{setupErr}</p>
          ) : !setup ? (
            <p className="text-sm text-muted-foreground">Checking the laptop…</p>
          ) : !setup.comfy ? (
            <p className="text-sm text-foreground">ComfyUI isn't installed on this computer, so it can't build shapes yet.</p>
          ) : (
            <>
              <p className="text-sm text-foreground">
                The RTX 5080 needs its 3D models first: a {setup.missing_gb} GB download ({setup.free_gb} GB free). It carries on by itself if it's cut off.
              </p>
              {setup.setting_up ? (
                <p role="status" className="mt-3 flex items-center gap-2 text-sm tabular-nums text-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {p?.step ?? "Working"}
                  {p?.total_mb ? ` · ${(p.done_mb! / 1000).toFixed(1)} of ${(p.total_mb / 1000).toFixed(1)} GB` : ""}
                </p>
              ) : (
                <Btn className="mt-3" onClick={() => base && void startSetup(base).then((s) => (setSetup(s), setSetupErr(s.error ?? null))).catch((e: Error) => setSetupErr(e.message))}>
                  {p?.error ? "Carry on downloading" : "Download 3D models"}
                </Btn>
              )}
              {p?.error && !setup.setting_up && <p className="mt-2 text-sm text-destructive">{p.error}</p>}
            </>
          )}
        </Panel>
      )}

      <Panel title="Print 3D">
        <p className="text-sm text-muted-foreground">
          One photo works, but the back is then a guess. Add the other sides for a true copy. Plain background, whole object in frame, same distance each time.
        </p>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {VIEWS.map((v) => {
            const ph = photos[v.id];
            return (
              <div key={v.id} className="relative">
                <label className={cn("og-hairline flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 overflow-hidden rounded-xl bg-card/60 p-2 text-center focus-within:ring-2 focus-within:ring-primary", busy && "pointer-events-none opacity-60")}>
                  {ph ? (
                    <img src={ph.url} alt={`${v.label} of the object`} className="h-full w-full object-contain" />
                  ) : (
                    <>
                      <ImagePlus className="h-5 w-5 text-primary" aria-hidden />
                      <span className="text-sm font-semibold text-foreground">{v.label}</span>
                      <span className="text-[11px] text-muted-foreground">{v.hint}</span>
                    </>
                  )}
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    disabled={busy}
                    aria-label={`${v.label} photo`}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f)
                        void loadPhoto(f)
                          .then((x) => (setPhotos((o) => ({ ...o, [v.id]: x })), setError(null)))
                          .catch(() => setError("That photo couldn't be opened. Use a JPG or PNG."));
                    }}
                  />
                </label>
                {ph && !busy && (
                  <button
                    aria-label={`Remove the ${v.label.toLowerCase()} photo`}
                    onClick={() => setPhotos(({ [v.id]: _, ...rest }) => rest)}
                    className="absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-full bg-background/90 text-foreground"
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="text-sm text-foreground">
            Height in mm
            <input className={cn(inputCls, "mt-1")} type="number" inputMode="decimal" min={5} max={1000} value={height} disabled={busy} onChange={(e) => setHeight(e.target.value)} />
            {!sizeOk && <span className="text-xs text-destructive">Between 5 and 1000 mm.</span>}
          </label>
          <label className="text-sm text-foreground">
            Printer
            <select className={cn(inputCls, "mt-1")} value={printer} disabled={busy} onChange={(e) => setPrinter(e.target.value as PrinterId)}>
              {PRINTERS.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}: {x.hint.toLowerCase()}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {busy ? (
            <>
              <span role="status" className="flex items-center gap-2 text-sm tabular-nums text-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {step}
              </span>
              <Btn variant="ghost" onClick={() => abort.current?.abort()}>
                Stop
              </Btn>
            </>
          ) : (
            <>
              <Btn disabled={!photos.front || !sizeOk || !ready} onClick={() => void makeOnGpu()}>
                Make it printable
              </Btn>
              <Btn variant="ghost" disabled={!photos.front || !sizeOk || !setup?.comfy} onClick={() => setAskMeshy(true)}>
                Use Meshy instead
              </Btn>
              {!photos.front && <span className="text-xs text-muted-foreground">Add the front photo to start.</span>}
            </>
          )}
        </div>
        {askMeshy && !busy && (
          <div className="og-hairline mt-3 rounded-xl bg-card/60 p-3">
            <p className="text-sm text-foreground">
              This sends {used.length === 1 ? "your photo" : `your ${used.length} photos`} to Meshy and uses {MESHY_CREDITS} Meshy credits.
            </p>
            <div className="mt-2 flex gap-2">
              <Btn onClick={() => void makeWithMeshy()}>Use {MESHY_CREDITS} credits</Btn>
              <Btn variant="ghost" onClick={() => setAskMeshy(false)}>
                Cancel
              </Btn>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        )}
      </Panel>

      {result && (
        <Panel title={result.report.ok ? "Ready to print" : "Not printable yet"}>
          <div className="flex items-start gap-2 text-sm text-foreground">
            {result.report.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden /> : <OctagonX className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />}
            <p>
              {result.report.ok
                ? `Closed solid, ${result.report.size_mm?.join(" × ")} mm (W × D × H), ${result.report.volume_cm3} cm³. The saved file was read back and passed.`
                : result.report.reasons.join(" ")}
            </p>
          </div>
          {result.preview && (
            <div className="mt-3">
              <Suspense fallback={<div className="h-72 rounded-xl bg-background/60 sm:h-96" />}>
                <ModelView stl={result.preview} />
              </Suspense>
              <p className="mt-1 text-xs text-muted-foreground">Drag to spin. Compare it with your object before you print: the checks prove it prints, not that a hidden side was guessed right.</p>
            </div>
          )}
          {[...warn, ...result.report.notes].length > 0 && (
            <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {[...warn, ...result.report.notes].map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex flex-wrap gap-2">
            {result.report.ok ? (
              (["model.3mf", "model.stl"] as const).map((f) => (
                <Btn key={f} variant={f === "model.3mf" ? "primary" : "ghost"} disabled={saving !== null} onClick={() => void save(f)}>
                  <span className="flex items-center gap-2">
                    {saving === f ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
                    {f === "model.3mf" ? "Download 3MF" : "Download STL"}
                  </span>
                </Btn>
              ))
            ) : result.report.min_height_mm && result.report.min_height_mm <= 1000 ? (
              <Btn onClick={() => setHeight(String(result.report.min_height_mm))}>Set height to {result.report.min_height_mm} mm</Btn>
            ) : null}
          </div>
        </Panel>
      )}
      {model && !busy && (
        <Btn variant="ghost" className="self-start" disabled={!sizeOk} onClick={() => void run((s) => check(model.m, model.by, s))}>
          Check again at {height} mm
        </Btn>
      )}
    </div>
  );
}
