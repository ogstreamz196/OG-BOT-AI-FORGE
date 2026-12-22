import { useEffect, useRef, useState } from "react";

/** Spin a finished model (an STL, Z up). Three.js loads only when a model is shown. */
export default function ModelView({ stl }: { stl: Blob }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stop = () => {};
    let gone = false;
    void (async () => {
      try {
        const [T, { STLLoader }, { OrbitControls }, data] = await Promise.all([
          import("three"),
          import("three/examples/jsm/loaders/STLLoader.js"),
          import("three/examples/jsm/controls/OrbitControls.js"),
          stl.arrayBuffer(),
        ]);
        const el = box.current;
        if (gone || !el) return;
        const geo = new STLLoader().parse(data);
        geo.computeBoundingSphere();
        const r = geo.boundingSphere?.radius || 1;
        const c = geo.boundingSphere!.center;
        const scene = new T.Scene();
        const mat = new T.MeshStandardMaterial({ color: 0xd9dde6, roughness: 0.6 });
        const mesh = new T.Mesh(geo, mat);
        mesh.position.set(-c.x, -c.y, -c.z);
        const up = new T.Group();
        up.rotation.x = -Math.PI / 2; // printers are Z up, the view is Y up
        up.add(mesh);
        scene.add(up, new T.HemisphereLight(0xffffff, 0x30343f, 2));
        const cam = new T.PerspectiveCamera(35, 1, r / 50, r * 50);
        cam.position.set(r * 1.6, r * 1.1, r * 3);
        const sun = new T.DirectionalLight(0xffffff, 2);
        cam.add(sun);
        scene.add(cam);
        const gl = new T.WebGLRenderer({ antialias: true, alpha: true });
        gl.setPixelRatio(Math.min(2, window.devicePixelRatio));
        el.appendChild(gl.domElement);
        const ctl = new OrbitControls(cam, gl.domElement);
        ctl.enablePan = false;
        const draw = () => gl.render(scene, cam);
        ctl.addEventListener("change", draw);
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
        fit();
        stop = () => {
          ro.disconnect();
          ctl.dispose();
          geo.dispose();
          mat.dispose();
          gl.dispose();
          gl.domElement.remove();
        };
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      stop();
    };
  }, [stl]);
  if (failed) return <p className="p-4 text-sm text-muted-foreground">The 3D view didn't load here. The files are fine to download.</p>;
  return <div ref={box} role="img" aria-label="3D model, drag to spin" className="h-72 w-full cursor-grab touch-none overflow-hidden rounded-xl bg-background/60 sm:h-96" />;
}
