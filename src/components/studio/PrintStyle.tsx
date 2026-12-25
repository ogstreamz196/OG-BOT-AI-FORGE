import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Brush, Camera, Download, Loader2, PaintBucket, Plus, Redo2, Rotate3d, RotateCw, Trash2, Undo2 } from "lucide-react";
import { cn } from "@/lib/utils";
import type { Peer } from "@/lib/drive-link";
import { fitShare, findPrint, styleModel, type PrinterId, type PrintReport } from "@/lib/print3d";
import {
  baseOutline,
  BASES,
  dab,
  dropColour,
  fillArea,
  FINISHES,
  furthestIn,
  MAX_COLOURS,
  nearestIn,
  packPaint,
  photoColours,
  pickColours,
  placeLetters,
  swapColour,
  type BaseSettings,
  type Finish,
  type PhotoView,
  type Quarter,
  type Shape,
  type StyleBody,
} from "@/lib/print-style";
import { makeLetters, type Letters } from "@/lib/print-letters";
import { Btn, inputCls } from "./ui";

const ModelView = lazy(() => import("./ModelView"));

type Look = { palette: string[]; paint: Uint8Array; finish: Finish | null; base: BaseSettings | null; front: Quarter };
/** The colours, texture and base of one model, as its chat keeps them. */
export type SavedLook = Look & { of: string; many: number };
/** The colour of a model nobody has coloured yet. */
const BARE = "#d9dde6";
const uncoloured = (l: Look) => l.palette.length === 1 && l.palette[0] === BARE;
type Tool = "spin" | "brush" | "fill";
type Name = "model.3mf" | "model.stl";

const chip = (on: boolean) =>
  cn("min-h-10 rounded-lg border px-3 py-1.5 text-sm transition", on ? "border-primary bg-primary/15 font-semibold text-foreground" : "border-border/70 bg-background/40 text-muted-foreground hover:text-foreground");

function Slider({ label, value, min, max, step = 1, unit = "", onChange }: { label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void }) {
  return (
    <label className="block text-sm text-foreground">
      <span className="flex justify-between">
        {label}
        <span className="tabular-nums text-muted-foreground">
          {value}
          {unit}
        </span>
      </span>
      <input type="range" className="h-8 w-full accent-primary" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Swatches({ palette, value, onPick, label }: { palette: string[]; value: number; onPick: (i: number) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {palette.map((c, i) => (
        <button
          key={i}
          aria-label={`Colour ${i + 1}, ${c}`}
          aria-pressed={value === i}
          onClick={() => onPick(i)}
          style={{ background: c }}
          className={cn("h-10 w-10 rounded-lg border border-border", value === i && "ring-2 ring-primary ring-offset-2 ring-offset-card")}
        />
      ))}
    </div>
  );
}

/** Colour, texture and base for a model that passed the print check, live; the laptop builds and re-checks the file. */
export function PrintStyle({ base, peers, id, report, shape, views, front, printer, session, saved, onLook, onError }: { base: string | null; peers: Peer[]; id: string; report: PrintReport; shape: Shape; views: PhotoView[]; front: Quarter; printer: PrinterId; session?: string | undefined; saved?: SavedLook | null; onLook?: (l: SavedLook) => void; onError: (m: string | null) => void }) {
  const raw = useRef<{ front: Quarter; rgb: Uint8Array } | null>(null);
  const fromPhotos = (f: Quarter, many: number) => {
    if (raw.current?.front !== f) raw.current = { front: f, rgb: photoColours(shape, views, f) };
    return pickColours(shape, raw.current.rgb, many);
  };
  const kept = saved?.of === id && saved.paint.length === shape.count ? saved : null;
  const [many, setMany] = useState(kept?.many ?? 6);
  /** Always in the photos' colours when there are any; colours the owner chose are never touched. */
  const coloured = (l: Look): Look => {
    if (!views.length || !uncoloured(l)) return l;
    const next = fromPhotos(front, many);
    return { ...l, ...next, front, base: l.base && { ...l.base, colour: nearestIn(next.palette, BARE), nameColour: nearestIn(next.palette, BARE) } };
  };
  const [look, setLook] = useState<Look>(() =>
    coloured(kept ? { palette: kept.palette, paint: kept.paint, finish: kept.finish, base: kept.base, front: kept.front } : { palette: [BARE], paint: new Uint8Array(shape.count), finish: null, base: null, front }),
  );
  const first = useRef(look);
  // The photos' sides can arrive after the model does.
  useEffect(() => {
    const next = coloured(look);
    if (next === look) return;
    if (look === first.current) first.current = next;
    setLook(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [views]);
  useEffect(() => {
    if (look !== first.current) onLook?.({ ...look, of: id, many });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, many]);
  const past = useRef<{ look: Look; key: string }[]>([]);
  const future = useRef<Look[]>([]);
  const [tab, setTab] = useState<"colour" | "texture" | "base">("colour");
  const [tool, setTool] = useState<Tool>("spin");
  const [size, setSize] = useState(4);
  const [fold, setFold] = useState(35);
  const [cur, setCur] = useState(0);
  const [rev, setRev] = useState(0);
  const [busy, setBusy] = useState<{ file: Name; step: string } | null>(null);
  const [built, setBuilt] = useState<{ look: Look; name: string; id: string; report: PrintReport } | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const pick = Math.min(cur, look.palette.length - 1);

  /** Every change can be undone; dragging one slider counts as one change. */
  const change = (next: Partial<Look>, key = "") => {
    const last = past.current[past.current.length - 1];
    if (!key || last?.key !== key) past.current = [...past.current.slice(-49), { look, key }];
    future.current = [];
    setLook({ ...look, ...next });
    onError(null);
  };
  const undo = () => {
    const p = past.current.pop();
    if (p) (future.current.push(look), setLook(p.look));
  };
  const redo = () => {
    const n = future.current.pop();
    if (n) (past.current.push({ look, key: "" }), setLook(n));
  };

  const recolour = (f: Quarter, n: number, key = "") => {
    const next = fromPhotos(f, n);
    const keep = (i: number) => nearestIn(next.palette, look.palette[i] ?? look.palette[0]!);
    change({ ...next, front: f, finish: look.finish && { ...look.finish, colour: -1 }, base: look.base && { ...look.base, colour: keep(look.base.colour), nameColour: keep(look.base.nameColour) } }, key);
    setCur(0);
  };
  const setColour = (c: string) => change({ palette: look.palette.map((x, i) => (i === pick ? c : x)) }, `c${pick}`);
  const addColour = () => {
    const fresh = ["#1c1c1e", "#ffffff", "#d62828", "#1d4ed8", "#f5b301", "#15803d", "#f97316", "#7c3aed", "#8b5a2b"].find((c) => !look.palette.includes(c)) ?? "#808080";
    change({ palette: [...look.palette, fresh] });
    setCur(look.palette.length);
  };
  const removeColour = () => {
    const rest = look.palette.filter((_, i) => i !== pick);
    const to = look.palette.indexOf(rest[nearestIn(rest, look.palette[pick]!)]!);
    const d = dropColour(look.palette, look.paint, pick, to);
    const move = (i: number) => ((i = i === pick ? to : i), i > pick ? i - 1 : i);
    change({ ...d, finish: look.finish && { ...look.finish, colour: look.finish.colour < 0 ? -1 : move(look.finish.colour) }, base: look.base && { ...look.base, colour: move(look.base.colour), nameColour: move(look.base.nameColour) } });
    setCur(0);
  };

  const stroke = useRef<{ before: Look; paint: Uint8Array } | null>(null);
  const onPaint = (phase: "start" | "move" | "end", face: number, at: number[]) => {
    if (tool === "fill") {
      if (phase !== "start") return;
      const paint = look.paint.slice();
      if (fillArea(shape, paint, face, pick, fold)) change({ paint });
      return;
    }
    if (phase === "start") {
      stroke.current = { before: look, paint: look.paint.slice() };
      past.current = [...past.current.slice(-49), { look, key: "" }];
      future.current = [];
      setLook({ ...look, paint: stroke.current.paint });
    }
    if (phase !== "end" && stroke.current && dab(shape, stroke.current.paint, at, face, size / 2, pick)) setRev((r) => r + 1);
    if (phase === "end" && stroke.current) {
      setLook((l) => ({ ...l, paint: stroke.current?.paint.slice() ?? l.paint }));
      stroke.current = null;
    }
  };

  // The name's letters.
  const b = look.base;
  const typed = b?.name.trim() ?? "";
  const [letters, setLetters] = useState<{ key: string; l: Letters | null }>({ key: "", l: null });
  const lettersKey = typed ? `${typed}|${b!.nameSize}` : "";
  useEffect(() => {
    if (!lettersKey) return;
    let gone = false;
    void makeLetters(typed, b!.nameSize)
      .then((l) => !gone && setLetters({ key: lettersKey, l }))
      .catch(() => !gone && onError("The letters didn't load. Check the connection and type the name again."));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lettersKey]);
  const l = lettersKey && letters.l ? letters.l : null;
  const lettersReady = !lettersKey || letters.key === lettersKey;
  const plate = useMemo(() => {
    if (!b) return null;
    const o = baseOutline(shape, b, look.front, l?.size ?? null);
    const put = (r: [number, number][]) => placeLetters([r], o.label!, look.front)[0]!;
    return {
      ...o,
      view: { outline: o.outline, top: o.top, thickness: b.thickness, bevel: b.bevel, colour: b.colour },
      name: l && o.label ? { letters: l.letters.map((x) => ({ outline: put(x.outline), holes: x.holes.map(put) })), rise: 0.8, colour: b.nameColour } : null,
    };
  }, [shape, b, l, look.front]);

  const total = useMemo(() => {
    let [x0, y0] = shape.min, [x1, y1] = shape.max;
    for (const [x, y] of plate?.outline ?? []) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (y0 = Math.min(y0, y)), (y1 = Math.max(y1, y));
    return [x1 - x0, y1 - y0, shape.max[2] - shape.min[2] + (b ? b.thickness - 0.4 : 0)].map((n) => Math.round(n * 10) / 10);
  }, [shape, plate, b]);
  const fits = fitShare(total, printer) >= 1;
  const worn = useMemo(() => {
    const seen = new Set<number>(look.paint);
    if (b) (seen.add(b.colour), typed && seen.add(b.nameColour));
    return new Set([...seen].map((i) => look.palette[i])).size;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, rev, typed]);
  const plain = worn === 1 && !look.finish && !b;
  /** The styled file has to be built on the docked laptop; what's already built only has to be fetched. */
  const locked = !base && !plain && !(built?.look === look && built.report.ok);
  /** Only colours were added: the checked model itself is still right, and an STL has no colours anyway. */
  const sameShape = !look.finish && !b;

  const save = async (file: Name, bare = file === "model.stl" && sameShape) => {
    onError(null);
    setBusy({ file, step: "Getting your file" });
    const ac = new AbortController();
    abort.current = ac;
    try {
      let from = id;
      if (!plain && !bare) {
        if (built?.look === look && built.report.ok) from = built.id;
        else {
          const body: StyleBody = { from: id, palette: look.palette };
          if (look.palette.length > 1) body.paint = await packPaint(look.paint);
          if (look.finish) body.finish = look.finish;
          if (plate) {
            body.base = plate.view;
            if (plate.name) body.text = { polys: plate.name.letters.flatMap((x) => [x.outline, ...x.holes]), rise: plate.name.rise, colour: plate.name.colour };
          }
          if (!base) return;
          const r = await styleModel(base, body, (step) => setBusy({ file, step }), ac.signal, session);
          if (!r.report.ok) throw new Error(r.report.reasons.join(" "));
          setBuilt({ look, name: typed, ...r });
          from = r.id;
        }
      }
      const got = await findPrint(peers, from, `/${file}`);
      if (!got) throw new Error(peers.some((p) => p.id === "pocket") ? "That file isn't on the computer any more. Make it again." : "The file is on the Pocket 4. Turn it on, then download it.");
      const url = URL.createObjectURL(await got.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = `og-print-${from}${file.slice(5)}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      if (!ac.signal.aborted) onError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const section = (title: string, body: ReactNode) => (
    <div>
      <p className="mb-1.5 text-sm font-semibold text-foreground">{title}</p>
      {body}
    </div>
  );
  const setFinish = (f: Partial<Finish>, key = "") => look.finish && change({ finish: { ...look.finish, ...f } }, key);
  const setBase = (x: Partial<BaseSettings>, key = "") => b && change({ base: { ...b, ...x } }, key);

  return (
    <div className="mt-3">
      <Suspense fallback={<div className="h-80 rounded-xl bg-background/60 sm:h-[28rem]" />}>
        <ModelView shape={shape} front={look.front} paint={look.paint} rev={rev} palette={look.palette} finish={look.finish} base={plate?.view ?? null} name={plate?.name ?? null} onPaint={tab === "colour" && tool !== "spin" ? onPaint : null} />
      </Suspense>
      <div className="mt-2 flex items-center justify-between gap-2">
        <p className={cn("text-sm tabular-nums", fits ? "text-muted-foreground" : "text-destructive")}>
          {total.join(" × ")} mm{fits ? "" : ": too big for this printer"}
        </p>
        <div className="flex gap-1">
          {([["Undo", Undo2, undo, past.current.length], ["Redo", Redo2, redo, future.current.length]] as const).map(([label, Icon, go, n]) => (
            <button key={label} aria-label={label} title={label} disabled={!n} onClick={go} className="flex h-10 w-10 items-center justify-center rounded-lg border border-border/70 text-foreground disabled:opacity-35">
              <Icon className="h-4 w-4" aria-hidden />
            </button>
          ))}
        </div>
      </div>

      <div role="tablist" aria-label="Style" className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-background/50 p-1">
        {(["colour", "texture", "base"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cn("min-h-10 rounded-lg text-sm font-semibold capitalize", tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground")}>
            {t}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="mt-3 flex flex-col gap-4">
        {tab === "colour" && (
          <>
            {views.length > 0 && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap gap-2">
                  <button className={chip(false)} onClick={() => recolour(look.front, many)}>
                    <Camera className="mr-2 inline h-4 w-4" aria-hidden />
                    Colour from my photos
                  </button>
                  <button className={chip(false)} title="If the photo's colours landed on the wrong side" onClick={() => recolour(((look.front + 1) % 4) as Quarter, many)}>
                    <RotateCw className="mr-2 inline h-4 w-4" aria-hidden />
                    Wrong side? Turn it
                  </button>
                </div>
                <Slider label="Colours to use from the photos" value={many} min={2} max={MAX_COLOURS} onChange={(n) => (setMany(n), recolour(look.front, n, "many"))} />
              </div>
            )}
            {section(
              "Your filaments",
              <>
                <Swatches label="Filament colours" palette={look.palette} value={pick} onPick={setCur} />
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <label className={cn(chip(false), "flex cursor-pointer items-center gap-2")}>
                    <input type="color" className="h-6 w-8 cursor-pointer bg-transparent" value={look.palette[pick]} onChange={(e) => setColour(e.target.value)} />
                    Change it
                  </label>
                  <button className={chip(false)} disabled={look.palette.length >= MAX_COLOURS} onClick={addColour}>
                    <Plus className="mr-1 inline h-4 w-4" aria-hidden />
                    Add
                  </button>
                  {look.palette.length > 1 && (
                    <button className={chip(false)} onClick={removeColour}>
                      <Trash2 className="mr-1 inline h-4 w-4" aria-hidden />
                      Remove
                    </button>
                  )}
                  <button className={chip(false)} onClick={() => change({ paint: new Uint8Array(shape.count).fill(pick) })}>
                    All in this colour
                  </button>
                </div>
              </>,
            )}
            {section(
              "Paint",
              <>
                <div className="flex flex-wrap gap-2">
                  {([["spin", "Spin", Rotate3d], ["brush", "Brush", Brush], ["fill", "Fill a part", PaintBucket]] as const).map(([t, label, Icon]) => (
                    <button key={t} aria-pressed={tool === t} className={chip(tool === t)} onClick={() => setTool(t)}>
                      <Icon className="mr-2 inline h-4 w-4" aria-hidden />
                      {label}
                    </button>
                  ))}
                </div>
                {tool === "brush" && <Slider label="Brush size" value={size} min={1} max={40} step={0.5} unit=" mm" onChange={setSize} />}
                {tool === "fill" && (
                  <>
                    <Slider label="Stop at folds sharper than" value={fold} min={5} max={180} step={5} unit="°" onChange={setFold} />
                    <p className="text-xs text-muted-foreground">Tap a part. It fills up to the next colour or fold. 180° fills the whole patch of that colour.</p>
                  </>
                )}
                {tool !== "spin" && <p className="mt-1 text-xs text-muted-foreground">Drag beside the model to spin it.</p>}
                {look.palette.length > 1 && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                    Swap the chosen colour for:
                    {look.palette.map((c, i) =>
                      i === pick ? null : <button key={i} aria-label={`Swap for colour ${i + 1}`} style={{ background: c }} className="h-9 w-9 rounded-lg border border-border" onClick={() => change({ paint: swapColour(look.paint, pick, i) })} />,
                    )}
                  </div>
                )}
              </>,
            )}
          </>
        )}

        {tab === "texture" && (
          <>
            <div className="flex flex-wrap gap-2">
              <button className={chip(!look.finish)} aria-pressed={!look.finish} onClick={() => change({ finish: null })}>
                Smooth
              </button>
              {FINISHES.map((f) => (
                <button key={f.id} className={chip(look.finish?.kind === f.id)} aria-pressed={look.finish?.kind === f.id} onClick={() => change({ finish: { depth: 0.6, size: 6, colour: -1, ...look.finish, kind: f.id } })}>
                  {f.label}
                </button>
              ))}
            </div>
            {look.finish ? (
              <>
                <Slider label="Depth" value={look.finish.depth} min={0.2} max={1.5} step={0.1} unit=" mm" onChange={(depth) => setFinish({ depth }, "depth")} />
                <Slider label="Pattern size" value={look.finish.size} min={3} max={30} step={0.5} unit=" mm" onChange={(size) => setFinish({ size }, "size")} />
                {look.palette.length > 1 &&
                  section(
                    "Where",
                    <div className="flex flex-wrap items-center gap-2">
                      <button className={chip(look.finish.colour < 0)} aria-pressed={look.finish.colour < 0} onClick={() => setFinish({ colour: -1 })}>
                        Everywhere
                      </button>
                      <Swatches label="Texture only on this colour" palette={look.palette} value={look.finish.colour} onPick={(colour) => setFinish({ colour })} />
                    </div>,
                  )}
                <p className="text-xs text-muted-foreground">This is real relief you can feel, added to the surface. It covers fine detail underneath, so keep it to plain areas.</p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Pick a pattern to raise it on the surface.</p>
            )}
          </>
        )}

        {tab === "base" && (
          <>
            <div className="flex flex-wrap gap-2">
              <button className={chip(!b)} aria-pressed={!b} onClick={() => change({ base: null })}>
                No base
              </button>
              {BASES.map((s) => (
                <button
                  key={s.id}
                  className={chip(b?.shape === s.id)}
                  aria-pressed={b?.shape === s.id}
                  onClick={() => change({ base: { margin: 5, thickness: 4, bevel: 1, colour: 0, name: "", nameSize: 8, nameColour: furthestIn(look.palette, look.palette[0]!), ...b, shape: s.id } })}
                >
                  {s.label}
                </button>
              ))}
            </div>
            {b && (
              <>
                <Slider label="Extra edge" value={b.margin} min={0} max={40} unit=" mm" onChange={(margin) => setBase({ margin }, "margin")} />
                <Slider label="Thickness" value={b.thickness} min={2} max={20} step={0.5} unit=" mm" onChange={(thickness) => setBase({ thickness, bevel: Math.min(b.bevel, thickness - 1) }, "thick")} />
                <Slider label="Sloped edge" value={b.bevel} min={0} max={Math.min(4, b.thickness - 1)} step={0.5} unit=" mm" onChange={(bevel) => setBase({ bevel }, "bevel")} />
                {section("Base colour", <Swatches label="Base colour" palette={look.palette} value={b.colour} onPick={(colour) => setBase({ colour })} />)}
                <label className="text-sm text-foreground">
                  Name on the front
                  <input className={cn(inputCls, "mt-1")} maxLength={24} value={b.name} placeholder="Leave empty for none" onChange={(e) => setBase({ name: e.target.value }, "name")} />
                </label>
                {typed && (
                  <>
                    <Slider label="Letter height" value={b.nameSize} min={5} max={25} unit=" mm" onChange={(nameSize) => setBase({ nameSize }, "nameSize")} />
                    {section("Letter colour", <Swatches label="Letter colour" palette={look.palette} value={b.nameColour} onPick={(nameColour) => setBase({ nameColour })} />)}
                    {look.palette[b.nameColour] === look.palette[b.colour] && <p className="text-xs text-muted-foreground">The letters are the same colour as the base. They still stand up 0.8 mm.</p>}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border/60 pt-4">
        {(["model.3mf", "model.stl"] as const).map((f) => (
          <Btn key={f} variant={f === "model.3mf" ? "primary" : "ghost"} disabled={busy !== null || !fits || !lettersReady || (locked && !(f === "model.stl" && sameShape))} onClick={() => void save(f)}>
            <span className="flex items-center gap-2">
              {busy?.file === f ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
              {f === "model.3mf" ? "Download 3MF" : "Download STL"}
            </span>
          </Btn>
        ))}
        {locked && sameShape && (
          <Btn variant="ghost" disabled={busy !== null || !fits} onClick={() => void save("model.3mf", true)}>
            Download 3MF without colours
          </Btn>
        )}
        {busy && (
          <span role="status" className="text-sm text-foreground">
            {busy.step}
          </span>
        )}
      </div>
      {locked && (
        <p className="mt-2 text-sm text-foreground">
          {sameShape
            ? "Building the colours into a 3MF needs the RTX 5080, so that download opens when it's docked. The other downloads work now."
            : "Your colours, texture and base are saved. Building them into a file needs the RTX 5080, so downloads open when it's docked."}
        </p>
      )}
      {built?.look === look && (
        <p className="mt-2 text-sm text-foreground">
          Built and checked again: closed solid, {built.report.size_mm?.join(" × ")} mm, {built.report.volume_cm3} cm³.
        </p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        {worn > 1
          ? `3MF keeps your ${worn} colours: open it in Bambu Studio, pick the ${printer.startsWith("h3c") ? `H3C with the ${printer === "h3c" ? "0.4" : "0.2"} mm nozzle` : "printer"}, and match each colour to a filament when it asks. STL has no colours.`
          : `Open the 3MF in Bambu Studio${printer.startsWith("h3c") ? ` and pick the H3C with the ${printer === "h3c" ? "0.4" : "0.2"} mm nozzle` : " or your own slicer"}.`}
        {report.supports ? " Turn on supports." : ""}
      </p>
    </div>
  );
}
