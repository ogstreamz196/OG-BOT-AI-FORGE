import { useEffect, useRef, useState } from "react";
import type { BufferGeometry, Mesh, MeshStandardMaterial } from "three";
import { FINISH_GLSL, FINISHES, rgb, type Finish, type Quarter, type Shape, type XY } from "@/lib/print-style";
import type { Letter } from "@/lib/print-letters";

export type BaseView = { outline: XY[]; top: XY[]; thickness: number; bevel: number; colour: number };
export type NameView = { letters: Letter[]; rise: number; colour: number };
type Props = {
  shape: Shape;
  front?: Quarter;
  /** A palette number per triangle. `rev` goes up whenever it changes. */
  paint: Uint8Array;
  rev: number;
  palette: string[];
  finish?: Finish | null;
  base?: BaseView | null;
  name?: NameView | null;
  /** Painting: a finger on the model paints, beside it spins. Without it every drag spins. */
  onPaint?: ((phase: "start" | "move" | "end", face: number, at: number[]) => void) | null;
};
type Api = {
  T: typeof import("three");
  geo: BufferGeometry;
  mat: MeshStandardMaterial;
  uniforms: Record<string, { value: number }>;
  baseMesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  nameMesh: Mesh<BufferGeometry, MeshStandardMaterial>;
  lift: (mm: number) => void;
  frame: (radius: number) => void;
  draw: () => void;
};

const SINK = 0.4; // same as og_print.py

/** The finished model, live: colours, texture, base and name. Z up, mm. Three.js loads only when a model is shown. */
export default function ModelView({ shape, front = 0, paint, rev, palette, finish = null, base = null, name = null, onPaint = null }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [api, setApi] = useState<Api | null>(null);
  const painter = useRef(onPaint);
  painter.current = onPaint;

  useEffect(() => {
    let stop = () => {};
    let gone = false;
    void (async () => {
      try {
        const [T, { OrbitControls }] = await Promise.all([import("three"), import("three/examples/jsm/controls/OrbitControls.js")]);
        const el = box.current;
        if (gone || !el) return;
        const geo = new T.BufferGeometry();
        geo.setAttribute("position", new T.BufferAttribute(shape.pos, 3));
        geo.setAttribute("normal", new T.BufferAttribute(shape.smooth, 3));
        geo.setAttribute("color", new T.BufferAttribute(new Float32Array(shape.count * 9).fill(0.7), 3));
        geo.setAttribute("ogOn", new T.BufferAttribute(new Float32Array(shape.count * 3), 1));
        const mat = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.6 });
        const uniforms = { ogKind: { value: 0 }, ogDepth: { value: 0 }, ogSize: { value: 5 } };
        mat.onBeforeCompile = (s) => {
          Object.assign(s.uniforms, uniforms);
          s.vertexShader = s.vertexShader
            .replace("#include <common>", "#include <common>\nattribute float ogOn; varying float vOn; varying vec3 vP; varying vec3 vN;")
            .replace("#include <begin_vertex>", "#include <begin_vertex>\nvOn=ogOn; vP=position; vN=normal;");
          s.fragmentShader = s.fragmentShader
            .replace("#include <common>", `#include <common>\nuniform mat3 normalMatrix; uniform int ogKind; uniform float ogDepth; uniform float ogSize; varying float vOn; varying vec3 vP; varying vec3 vN;\n${FINISH_GLSL}`)
            .replace(
              "#include <normal_fragment_maps>",
              `#include <normal_fragment_maps>
              if(ogKind>0 && vOn>.5){
                float e=ogSize*.02, h=ogFinish(vP);
                vec3 g=vec3(ogFinish(vP+vec3(e,0.,0.))-h,ogFinish(vP+vec3(0.,e,0.))-h,ogFinish(vP+vec3(0.,0.,e))-h)/e*ogDepth*clamp(vP.z/1.5,0.,1.);
                vec3 n0=normalize(vN);
                normal=normalize(normalMatrix*(n0-(g-dot(g,n0)*n0)));
              }`,
            )
            .replace("#include <color_fragment>", "#include <color_fragment>\nif(ogKind>0 && vOn>.5) diffuseColor.rgb*=mix(1.,.72+.28*ogFinish(vP),min(1.,ogDepth*2.));");
        };
        const mesh = new T.Mesh(geo, mat);
        const baseMesh = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ roughness: 0.6 }));
        const nameMesh = new T.Mesh(new T.BufferGeometry(), new T.MeshStandardMaterial({ roughness: 0.6 }));
        baseMesh.visible = nameMesh.visible = false;
        const turn = new T.Group(); // its front towards you
        turn.rotation.z = (-front * Math.PI) / 2;
        turn.add(mesh, baseMesh, nameMesh);
        const up = new T.Group();
        up.rotation.x = -Math.PI / 2; // printers are Z up, the view is Y up
        up.add(turn);
        const mid = (shape.max[2] + shape.min[2]) / 2;
        up.position.y = -mid;
        const scene = new T.Scene();
        scene.add(up, new T.HemisphereLight(0xffffff, 0x30343f, 2));
        const cam = new T.PerspectiveCamera(35, 1, 1, 10_000);
        cam.position.set(0.45, 0.35, 0.9);
        const sun = new T.DirectionalLight(0xffffff, 2);
        sun.position.set(-0.6, 0.8, 0.4);
        cam.add(sun);
        scene.add(cam);
        const gl = new T.WebGLRenderer({ antialias: true, alpha: true });
        gl.setPixelRatio(Math.min(2, window.devicePixelRatio));
        el.appendChild(gl.domElement);
        const draw = () => gl.render(scene, cam);

        // Painting listens before the spin controls do, so a stroke never spins the model.
        const ray = new T.Raycaster();
        const at = new T.Vector2();
        const hit = (e: PointerEvent) => {
          const r = gl.domElement.getBoundingClientRect();
          at.set(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2);
          ray.setFromCamera(at, cam);
          const h = ray.intersectObject(mesh, false)[0];
          return h && h.faceIndex != null ? { face: h.faceIndex, p: mesh.worldToLocal(h.point.clone()).toArray() } : null;
        };
        let stroke: number | null = null;
        let waiting: PointerEvent | null = null;
        const down = (e: PointerEvent) => {
          if (!painter.current || stroke !== null || e.button > 0) return;
          const h = hit(e);
          if (!h) return;
          stroke = e.pointerId;
          ctl.enabled = false;
          painter.current("start", h.face, h.p);
        };
        const move = (e: PointerEvent) => {
          if (e.pointerId !== stroke) return;
          if (!waiting)
            requestAnimationFrame(() => {
              const h = waiting && stroke !== null && hit(waiting);
              waiting = null;
              if (h) painter.current?.("move", h.face, h.p);
            });
          waiting = e;
        };
        const done = (e: PointerEvent) => {
          if (e.pointerId !== stroke) return;
          stroke = null;
          ctl.enabled = true;
          painter.current?.("end", -1, []);
        };
        const ctlHost = gl.domElement;
        ctlHost.addEventListener("pointerdown", down);
        ctlHost.addEventListener("pointermove", move);
        window.addEventListener("pointerup", done);
        window.addEventListener("pointercancel", done);
        const ctl = new OrbitControls(cam, ctlHost);
        ctl.enablePan = false;
        ctl.addEventListener("change", draw);

        let far = 0;
        const frame = (radius: number) => {
          if (Math.abs(radius - far) < far * 0.05) return;
          far = radius;
          cam.position.setLength(radius * 3.7);
          cam.near = radius / 50;
          cam.far = radius * 50;
          cam.updateProjectionMatrix();
          ctl.minDistance = radius * 0.6;
          ctl.maxDistance = radius * 8;
          ctl.update();
        };
        const fit = () => {
          const w = el.clientWidth || 300;
          const h = el.clientHeight || 300;
          gl.setSize(w, h);
          cam.aspect = w / h;
          cam.updateProjectionMatrix();
          draw();
        };
        const ro = new ResizeObserver(fit);
        ro.observe(el);
        frame(Math.hypot(...[0, 1, 2].map((k) => shape.max[k]! - shape.min[k]!)) / 2);
        fit();
        setApi({ T, geo, mat, uniforms, baseMesh, nameMesh, lift: (mm) => void (mesh.position.z = mm), frame, draw });
        stop = () => {
          ro.disconnect();
          ctl.dispose();
          window.removeEventListener("pointerup", done);
          window.removeEventListener("pointercancel", done);
          for (const m of [mesh, baseMesh, nameMesh]) (m.geometry.dispose(), m.material.dispose());
          gl.dispose();
          gl.domElement.remove();
        };
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      setApi(null);
      stop();
    };
  }, [shape, front]);

  // Colours, and where the texture goes.
  useEffect(() => {
    if (!api) return;
    const c = api.geo.getAttribute("color"), on = api.geo.getAttribute("ogOn");
    const ca = c.array as Float32Array, oa = on.array as Float32Array;
    const lin = palette.map((h) => new api.T.Color(h).toArray());
    for (let t = 0; t < shape.count; t++) {
      const [r, g, b] = (lin[paint[t]!] ?? lin[0]!) as [number, number, number];
      const o = !finish || finish.colour < 0 || finish.colour === paint[t] ? 1 : 0;
      for (let k = 0; k < 3; k++) {
        const i = t * 9 + k * 3;
        ca[i] = r;
        ca[i + 1] = g;
        ca[i + 2] = b;
        oa[t * 3 + k] = o;
      }
    }
    c.needsUpdate = on.needsUpdate = true;
    api.uniforms["ogKind"]!.value = finish ? FINISHES.findIndex((f) => f.id === finish.kind) + 1 : 0;
    api.uniforms["ogDepth"]!.value = finish?.depth ?? 0;
    api.uniforms["ogSize"]!.value = finish?.size ?? 5;
    api.draw();
  }, [api, shape, paint, rev, palette, finish]);

  useEffect(() => {
    if (!api) return;
    const { T, baseMesh, nameMesh } = api;
    const paintIt = (m: typeof baseMesh, i: number) => m.material.color.set(palette[i] ?? "#888888");
    baseMesh.visible = !!base;
    nameMesh.visible = !!base && !!name;
    api.lift(base ? base.thickness - SINK : 0);
    let radius = Math.hypot(...[0, 1, 2].map((k) => shape.max[k]! - shape.min[k]!)) / 2;
    if (base) {
      const t = base.thickness;
      const n = base.outline.length;
      const v: number[] = [];
      const rings = [
        base.outline.map((p) => [...p, 0]),
        base.outline.map((p) => [...p, t - base.bevel]),
        base.top.map((p) => [...p, t]),
      ];
      const tri = (...p: number[][]) => p.forEach((q) => v.push(...q));
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        for (const k of [0, 1]) {
          const a = rings[k]!, b = rings[k + 1]!;
          tri(a[i]!, a[j]!, b[j]!);
          tri(a[i]!, b[j]!, b[i]!);
        }
        if (i > 0 && i < n - 1) {
          tri(rings[2]![0]!, rings[2]![i]!, rings[2]![i + 1]!);
          tri(rings[0]![0]!, rings[0]![i + 1]!, rings[0]![i]!);
        }
      }
      baseMesh.geometry.dispose();
      baseMesh.geometry = new T.BufferGeometry().setAttribute("position", new T.Float32BufferAttribute(v, 3));
      baseMesh.geometry.computeVertexNormals();
      paintIt(baseMesh, base.colour);
      radius = Math.max(radius, ...base.outline.map((p) => Math.hypot(...p, (shape.max[2] - shape.min[2]) / 2 + base.thickness)));
    }
    if (base && name) {
      const pts = (r: XY[]) => r.map((p) => new T.Vector2(...p));
      const shapes = name.letters.map((l) => {
        const s = new T.Shape(pts(l.outline));
        s.holes = l.holes.map((h) => new T.Path(pts(h)));
        return s;
      });
      nameMesh.geometry.dispose();
      nameMesh.geometry = new T.ExtrudeGeometry(shapes, { depth: name.rise + SINK, bevelEnabled: false });
      nameMesh.position.z = base.thickness - SINK;
      paintIt(nameMesh, name.colour);
    }
    api.frame(radius);
    api.draw();
  }, [api, shape, base, name, palette]);

  if (failed) return <p className="p-4 text-sm text-muted-foreground">The 3D view didn't load here. The files are fine to download.</p>;
  return (
    <div
      ref={box}
      role="img"
      aria-label={onPaint ? "3D model: drag on it to paint, beside it to spin" : "3D model, drag to spin"}
      className={`h-80 w-full touch-none overflow-hidden rounded-xl bg-background/60 sm:h-[28rem] ${onPaint ? "cursor-crosshair" : "cursor-grab"}`}
    />
  );
}
