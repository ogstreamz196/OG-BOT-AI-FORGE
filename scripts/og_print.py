"""OG BOT print-ready step (kit 1.9.9; the owner, 2026-12-22: "I want image to 3d printable ... it cant fail").

Turns a 3D model made from a photo (Meshy now, the RTX 5080 later) into files a 3D printer can always print,
or refuses with the reason. Nothing unprintable is ever handed out.

  python og_print.py --setup                       installs what it needs (trimesh, manifold3d, pymeshfix,
                                                   fast_simplification, networkx) into the Python running it
  python og_print.py --src MODEL --out DIR --height-mm 100 --printer fdm [--up y|z] [--max-faces 600000]

The drive server runs it with ComfyUI's own Python (beast mode). It writes DIR/report.json and, only when
every check passes, DIR/model.stl and DIR/model.3mf (millimetres, standing on the bed).

Steps: load -> stand it up (Z up) -> clean -> drop floating bits -> slim to a slicer-friendly size ->
repair holes -> prove it's a closed solid (manifold3d, the same kind of check slicers trust) -> size in mm ->
flat base -> wall thickness -> overhangs -> write STL + 3MF -> read the STL back and prove it again.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.request
import zipfile
from urllib.parse import urlsplit

NEEDS = ["trimesh", "networkx", "manifold3d", "pymeshfix", "fast_simplification"]
MIN_WALL_MM = {"fdm": 1.0, "sla": 0.8, "full_color": 2.0}
THIN_LIMIT = 0.05          # more than 5% of the surface thinner than the printer's minimum wall = blocked
JUNK_SHARE = 0.005         # loose pieces under 0.5% of the faces are dust from the AI: removed
BASE_MIN_SHARE = 0.02      # a base touching the bed with under 2% of the footprint gets a flat cut
BASE_MAX_CUT = 0.03        # never cut more than 3% of the height to make that flat base


# The RTX 5080 engine: Pixal3D (MIT, UK allowed; Hunyuan3D's licence excludes the UK) with the nodes built into
# ComfyUI. Pinned to exact files: size and SHA-256 are checked, so a cut-off or changed download is never used.
HF = "https://huggingface.co/Comfy-Org/"
_PIX = HF + "Pixal3D/resolve/18e1dedea2294d98e81a74897e6e760fb268ac07/"
MODELS = [  # (folder in ComfyUI/models, file, url, bytes, sha256)
    ("diffusion_models", "pixal3d_int8_convrot.safetensors",
     _PIX + "diffusion_models/pixal3d_int8_convrot.safetensors", 5584555824,
     "4621eac3b715484f79303c7152af641fe0b2b14f4d0e3d394fd6922d00f955ec"),
    ("diffusion_models", "pixal3d_multiview_int8_convrot.safetensors",
     _PIX + "diffusion_models/pixal3d_multiview_int8_convrot.safetensors", 5584555824,
     "6b1eb3328930d921d3b57508d9c46cceec1c174dcedeebc14f176ab67d49f477"),
    ("vae", "trellis_2_shape_vae_bf16.safetensors",
     _PIX + "vae/trellis_2_shape_vae_bf16.safetensors", 1095844024,
     "de0cb4949a76c59ee5c091a995a69bcc8c51d5aeda939f0c641a50d2a72341f4"),
    ("clip_vision", "dino_v3_L_naf_fp32.safetensors",
     _PIX + "clip_vision/dino_v3_L_naf_fp32.safetensors", 1215214176,
     "4ad2ec4e0879a5b5b04cd97325cc37da954a7b6edca5170b86510f17f2b2290f"),
    ("geometry_estimation", "moge_2_vitl_normal_fp16.safetensors",
     HF + "MoGe/resolve/1484985258ba7ef45c314144fcf0e90924ffbf44/geometry_estimation/moge_2_vitl_normal_fp16.safetensors",
     661859924, "cb1a692d03235671e959e81360d7b4d9f44aefadb1f852d6ca6aa17799d5e31f"),
    ("background_removal", "birefnet.safetensors",
     HF + "BiRefNet/resolve/884af709e9b795d89dafbf97f29c8d6a2386f5c6/background_removal/birefnet.safetensors",
     444473596, "9ab37426bf4de0567af6b5d21b16151357149139362e6e8992021b8ce356a154"),
]


def setup() -> int:
    """Install the mesh tools into this Python (ComfyUI's on the beast machine). Safe to run again."""
    r = subprocess.run([sys.executable, "-s", "-m", "pip", "install", "--quiet", *NEEDS],
                       capture_output=True, text=True, timeout=1800)
    print(r.stdout[-2000:], r.stderr[-2000:])
    return r.returncode


def stand_up(v, up: str):
    """glTF/GLB models are Y-up; printers and STL are Z-up. Pure."""
    import numpy as np
    if up == "y":
        return np.column_stack([v[:, 0], -v[:, 2], v[:, 1]])
    return v


def write_3mf(path: str, v, f) -> None:
    """A plain 3MF (one object, millimetres) with only the standard library. Every slicer opens it."""
    verts = "".join(f'<vertex x="{x:.4f}" y="{y:.4f}" z="{z:.4f}"/>' for x, y, z in v)
    tris = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"/>' for a, b, c in f)
    model = ('<?xml version="1.0" encoding="UTF-8"?>\n'
             '<model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">'
             '<metadata name="Application">OG BOT Forge</metadata>'
             f'<resources><object id="1" type="model"><mesh><vertices>{verts}</vertices>'
             f'<triangles>{tris}</triangles></mesh></object></resources>'
             '<build><item objectid="1"/></build></model>')
    types = ('<?xml version="1.0" encoding="UTF-8"?>\n'
             '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
             '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
             '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
             '</Types>')
    rels = ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Target="/3D/3dmodel.model" Id="rel0" '
            'Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", types)
        z.writestr("_rels/.rels", rels)
        z.writestr("3D/3dmodel.model", model)


def write_preview(path: str, mesh, faces: int = 60_000) -> None:
    """A light copy for the spinning view in the studio (loads quickly on a phone). Never printed."""
    import numpy as np
    import trimesh
    if len(mesh.faces) > faces:
        import fast_simplification
        v, f = fast_simplification.simplify(mesh.vertices.astype(np.float32), mesh.faces.astype(np.int64),
                                            target_reduction=1 - faces / len(mesh.faces))
        mesh = trimesh.Trimesh(v, f, process=False)
    mesh.export(path)


def to_manifold(v, f):
    """The gatekeeper: manifold3d only accepts a closed, consistently facing solid. None when it isn't one."""
    import manifold3d
    import numpy as np
    try:
        m = manifold3d.Manifold(manifold3d.Mesh(np.ascontiguousarray(v, dtype=np.float32),
                                                np.ascontiguousarray(f, dtype=np.uint32)))
    except Exception:  # noqa: BLE001
        return None
    if m.status() != manifold3d.Error.NoError or m.is_empty() or m.volume() <= 0:
        return None
    return m


def meshfix(v, f):
    """MeshFix (Marco Attene's): closes holes, removes self-crossings and edges shared by more than two faces."""
    import numpy as np
    import pymeshfix
    fx = pymeshfix.MeshFix(np.asarray(v, dtype=np.float64), np.asarray(f, dtype=np.int32))
    fx.repair()
    ff = np.asarray(fx.faces)
    if ff.ndim == 1:                                           # pyvista-style flat faces: [3, a, b, c, ...]
        ff = ff.reshape(-1, 4)[:, 1:]
    return np.asarray(fx.points, dtype=np.float64), ff.astype(np.int64)


def slicer_ok(stl_path: str) -> bool:
    """Read the saved STL the way slicers do (points joined only when exactly equal) and demand a closed solid:
    every edge shared by exactly two faces, facing consistently, positive volume, and manifold3d agrees."""
    import numpy as np
    import trimesh
    raw = trimesh.load(stl_path, force="mesh", process=False)
    pts = raw.triangles.reshape(-1, 3).astype(np.float32)
    uniq, inv = np.unique(pts, axis=0, return_inverse=True)
    m = trimesh.Trimesh(uniq.astype(np.float64), inv.reshape(-1, 3), process=False)
    edges = np.sort(m.edges, axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    return bool((counts == 2).all() and m.is_winding_consistent and m.volume > 0
                and to_manifold(m.vertices, m.faces) is not None)


def from_manifold(m):
    import numpy as np
    mesh = m.to_mesh()
    return np.asarray(mesh.vert_properties)[:, :3].astype(np.float64), np.asarray(mesh.tri_verts).astype(np.int64)


def wall_thickness(mesh, solid, samples: int = 3000):
    """Thickness at random points: shoot a ray inwards and measure to the far side. Returns mm values.
    Uses manifold3d's ray cast (trimesh's ray tool without Embree ran a 16 GB machine out of memory)."""
    import numpy as np
    import trimesh
    pts, idx = trimesh.sample.sample_surface(mesh, samples, seed=7)
    n = mesh.face_normals[idx]
    seg = float(mesh.scale) * 2
    out = []
    for p, d in zip(pts, n):
        start = p - d * 1e-4
        hits = solid.ray_cast(tuple(start), tuple(p - d * seg))
        if hits:
            out.append(hits[0].distance * seg)                # distance is a share of the segment
    return np.asarray(out)


def prepare(src: str, out: str, height_mm: float, printer: str, up: str = "y", max_faces: int = 600_000) -> dict:
    import numpy as np
    import trimesh
    t0 = time.time()
    rep: dict = {"ok": False, "status": "blocked", "reasons": [], "notes": [], "printer": printer,
                 "height_mm": height_mm}
    min_wall = MIN_WALL_MM.get(printer, 1.0)

    def block(msg: str) -> dict:
        rep["reasons"].append(msg)
        rep["seconds"] = round(time.time() - t0, 1)
        return rep

    mesh = trimesh.load(src, force="mesh", process=False)
    if not isinstance(mesh, trimesh.Trimesh) or len(mesh.faces) == 0:
        return block("The file has no 3D shape in it.")
    rep["faces_in"] = int(len(mesh.faces))
    v = stand_up(np.asarray(mesh.vertices, dtype=np.float64), up)
    mesh = trimesh.Trimesh(v, mesh.faces, process=True)       # merges duplicate points
    mesh.update_faces(mesh.nondegenerate_faces())
    mesh.update_faces(mesh.unique_faces())
    mesh.remove_unreferenced_vertices()
    hull = float(mesh.convex_hull.volume) or 1.0
    if mesh.is_watertight and abs(mesh.volume) < 0.3 * hull:
        rep["notes"].append("It's hollow inside (a shell), like a cup or vase: the walls are checked below.")
        rep["hollow"] = True

    # Loose dust from the AI: drop pieces under JUNK_SHARE of the faces; say so when real parts are separate.
    parts = mesh.split(only_watertight=False)
    if len(parts) > 1:
        keep = [p for p in parts if len(p.faces) >= JUNK_SHARE * len(mesh.faces)]
        dropped = len(parts) - len(keep)
        if dropped:
            rep["notes"].append(f"Removed {dropped} loose speck{'s' if dropped > 1 else ''} the AI left floating.")
        mesh = trimesh.util.concatenate(keep) if len(keep) > 1 else keep[0]
        if len(keep) > 1:
            rep["notes"].append(f"{len(keep)} separate parts: they print as separate pieces.")

    # Slim to a size slicers handle well. Detail kept far below what a printer can show.
    if len(mesh.faces) > max_faces:
        import fast_simplification
        reduce = 1 - max_faces / len(mesh.faces)
        vs, fs = fast_simplification.simplify(mesh.vertices.astype(np.float32), mesh.faces.astype(np.int64),
                                              target_reduction=reduce)
        slim = trimesh.Trimesh(vs, fs, process=True)
        if to_manifold(slim.vertices, slim.faces) is not None or to_manifold(mesh.vertices, mesh.faces) is None:
            mesh = slim
            rep["notes"].append(f"Slimmed from {rep['faces_in']:,} to {len(mesh.faces):,} faces (no visible change).")
        else:
            rep["notes"].append("Kept full detail: slimming would have opened the surface.")

    solid = to_manifold(mesh.vertices, mesh.faces)
    if solid is None:
        trimesh.repair.fix_normals(mesh)
        fv, ff = meshfix(mesh.vertices, mesh.faces)
        mesh = trimesh.Trimesh(fv, ff, process=True)
        solid = to_manifold(mesh.vertices, mesh.faces)
        rep["notes"].append("Closed holes and fixed the surface so it's one solid.")
        rep["repaired"] = True
    if solid is None:
        return block("The surface couldn't be closed into a solid. Try a clearer photo of the whole object.")

    # Size in millimetres, centred, standing on the bed.
    lo, hi = solid.bounding_box()[:3], solid.bounding_box()[3:]
    h = hi[2] - lo[2]
    if h <= 0:
        return block("The model is flat.")
    s = height_mm / h
    solid = solid.translate((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2])).scale((s, s, s))

    # Flat base: if almost nothing touches the bed, cut a thin slice off the bottom (never more than 3%).
    v, f = from_manifold(solid)
    mesh = trimesh.Trimesh(v, f, process=False)
    foot = float(mesh.convex_hull.area_faces[mesh.convex_hull.face_normals[:, 2] < -0.99].sum()) or 1.0

    def base_area(m: "trimesh.Trimesh") -> float:
        down = (m.face_normals[:, 2] < -0.95) & (m.triangles_center[:, 2] < 0.2)
        return float(m.area_faces[down].sum())

    base = base_area(mesh)
    if base < BASE_MIN_SHARE * foot:
        best = None
        for share in (0.005, 0.01, 0.02, BASE_MAX_CUT):
            cut = solid.trim_by_plane((0, 0, 1), share * height_mm)
            if cut.status() != cut.status().__class__.NoError or cut.is_empty():
                continue
            cut = cut.translate((0, 0, -share * height_mm))
            cv, cf = from_manifold(cut)
            cm = trimesh.Trimesh(cv, cf, process=False)
            best = (share, cut, cm)
            if base_area(cm) >= BASE_MIN_SHARE * foot:
                break
        if best:
            share, solid, mesh = best
            rep["notes"].append(f"Flattened the bottom by {share * height_mm:.1f} mm so it stands on the bed.")
            # the cut made it shorter: grow back to the height asked for
            g = height_mm / (height_mm * (1 - share))
            solid = solid.scale((g, g, g))
            v, f = from_manifold(solid)
            mesh = trimesh.Trimesh(v, f, process=False)
        base = base_area(mesh)
    rep["base_mm2"] = round(base, 1)

    ext = mesh.extents
    rep["size_mm"] = [round(float(x), 1) for x in ext]
    rep["volume_cm3"] = round(float(solid.volume()) / 1000, 2)
    rep["faces_out"] = int(len(mesh.faces))
    if not mesh.is_watertight or not mesh.is_winding_consistent:
        return block("The final shape didn't pass the closed-solid check.")

    # Wall thickness.
    t = wall_thickness(mesh, solid)
    if len(t):
        thin = float((t < min_wall).mean())
        rep["thin_share"] = round(thin, 3)
        rep["thinnest_mm"] = round(float(np.percentile(t, 2)), 2)
        if thin > THIN_LIMIT:
            need = height_mm * min_wall / max(float(np.percentile(t, THIN_LIMIT * 100)), 1e-6)
            rep["min_height_mm"] = int(np.ceil(need / 5) * 5)
            return block(f"{thin:.0%} of it is thinner than {min_wall} mm, so those parts would break or not "
                         f"print. Print it at least {rep['min_height_mm']} mm tall, or pick a sturdier photo.")
        if thin > 0.01:
            rep["notes"].append(f"A few tiny spots ({thin:.1%}) are under {min_wall} mm: fine for most prints.")

    # Overhangs (information only: slicers add supports).
    n = mesh.face_normals
    over = (n[:, 2] < -0.707) & (mesh.triangles_center[:, 2] > 0.5)
    share = float(mesh.area_faces[over].sum() / mesh.area)
    rep["overhang_share"] = round(share, 3)
    rep["supports"] = share > 0.01
    if rep["supports"]:
        rep["notes"].append("Has steep overhangs: turn on supports in your slicer.")

    os.makedirs(out, exist_ok=True)
    stl, mf = os.path.join(out, "model.stl"), os.path.join(out, "model.3mf")
    for attempt in range(2):
        mesh.export(stl)
        if slicer_ok(stl):                                 # the last word: the saved file, read like a slicer
            break
        if attempt == 0:                                   # two pieces touching at one edge: separate them
            fv, ff = meshfix(mesh.vertices, mesh.faces)
            mesh = trimesh.Trimesh(fv, ff, process=True)
            rep["notes"].append("Separated two spots that only touched at an edge.")
    else:
        os.remove(stl)
        return block("The saved file didn't pass the final check.")
    write_3mf(mf, mesh.vertices, mesh.faces)
    rep["faces_out"] = int(len(mesh.faces))
    write_preview(os.path.join(out, "preview.stl"), mesh)
    rep.update(ok=True, status="ready", files=["model.stl", "model.3mf"], seconds=round(time.time() - t0, 1))
    return rep


# ── The print desk: what the drive server uses (standard library only) ─────────────────────────────
FILES = {"model.stl": "model/stl", "model.3mf": "model/3mf", "preview.stl": "model/stl"}
JOB_ID = re.compile(r"^[0-9]{8}-[0-9]{6}-[0-9a-f]{6}$")
JOB_TIMEOUT_S = 15 * 60


def meshy_url_ok(url: str) -> bool:
    """Only Meshy's own file host: this server never downloads from any other address it's given. Pure."""
    try:
        u = urlsplit(url)
        return u.scheme == "https" and u.hostname == "assets.meshy.ai" and u.port in (None, 443) and not u.username
    except ValueError:
        return False


def inside(base: str, *parts: str) -> str | None:
    """A path under base, or None when it would leave it. Pure."""
    base = os.path.realpath(base)
    path = os.path.realpath(os.path.join(base, *parts))
    return path if path.startswith(base + os.sep) else None


def download(url: str, path: str, size: int, sha: str, progress=lambda n: None, opener=urllib.request.urlopen) -> None:
    """Download with resume into path + '.part', check size and SHA-256, then put it in place."""
    part = path + ".part"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if have > size:
        os.remove(part)
        have = 0
    if have < size:
        headers = {"User-Agent": "og-drive"}
        if have:
            headers["Range"] = f"bytes={have}-"
        with opener(urllib.request.Request(url, headers=headers), timeout=60) as r:
            if have and getattr(r, "status", 200) != 206:
                have = 0                                        # the server sent the whole file again
            with open(part, "ab" if have else "wb") as f:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    f.write(b)
                    have += len(b)
                    progress(have)
    if os.path.getsize(part) != size:
        raise OSError(f"{os.path.basename(path)} was cut off; it carries on from here next time")
    h = hashlib.sha256()
    with open(part, "rb") as f:
        for b in iter(lambda: f.read(1 << 22), b""):
            h.update(b)
    if h.hexdigest() != sha:
        os.remove(part)
        raise OSError(f"{os.path.basename(path)} didn't match its fingerprint and was thrown away")
    os.replace(part, path)


class PrintDesk:
    """Print Studio on this computer: one-time setup (downloads) and one print check at a time."""

    def __init__(self, here: str, root: str, log=print):
        self.here, self.root, self.log = here, root, log
        self.portable = os.path.join(root, "ComfyUI_windows_portable")
        self.python = os.path.join(self.portable, "python_embeded", "python.exe")
        self.comfy = os.path.join(self.portable, "ComfyUI")
        self.out = os.path.join(root, "prints")
        self.marker = os.path.join(root, "logs", "print-tools")
        self.lock = threading.Lock()
        self.jobs: dict[str, dict] = {}
        self.setting_up = False
        self.progress: dict = {}

    # one-time setup
    def missing(self) -> list[tuple]:
        out = []
        for m in MODELS:
            p = os.path.join(self.comfy, "models", m[0], m[1])
            if not (os.path.exists(p) and os.path.getsize(p) == m[3]):
                out.append(m)
        return out

    def tools_ready(self) -> bool:
        try:
            with open(self.marker, encoding="utf-8") as f:
                return f.read().strip() == " ".join(NEEDS)
        except OSError:
            return False

    def status(self) -> dict:
        has = os.path.exists(self.python)
        miss = self.missing() if has else MODELS
        try:
            free = shutil.disk_usage(self.root).free
        except OSError:
            free = 0
        return {"comfy": has, "tools": self.tools_ready(), "models": not miss,
                "missing_gb": round(sum(m[3] for m in miss) / 1e9, 1), "free_gb": round(free / 1e9, 1),
                "setting_up": self.setting_up, **({"progress": self.progress} if self.progress else {})}

    def busy(self) -> bool:
        return self.setting_up or any(j.get("state") == "running" for j in list(self.jobs.values()))

    def unfinished(self) -> bool:
        """Was a model download cut off? Its .part file is there, or some of the big Pixal3D files are and others not."""
        if not os.path.exists(self.python):
            return False
        miss = {m[1] for m in self.missing()}
        if not miss:
            return False
        started = any(os.path.exists(os.path.join(self.comfy, "models", m[0], m[1] + ".part")) for m in MODELS)
        return started or any(m[1].startswith("pixal3d") and m[1] not in miss for m in MODELS)

    def start_setup(self, models: bool = True) -> dict:
        with self.lock:
            st = self.status()
            if not st["comfy"]:
                return {**st, "error": "ComfyUI isn't installed on this computer."}
            if self.setting_up:
                return st
            if models and st["free_gb"] < st["missing_gb"] + 5:
                return {**st, "error": f"Not enough space: it needs {st['missing_gb'] + 5:.0f} GB free."}
            self.setting_up = True
            self.progress = {"step": "Starting"}
        threading.Thread(target=self._setup, args=(models,), daemon=True).start()
        return self.status()

    def _setup(self, models: bool) -> None:
        try:
            self.install_tools()
            todo = self.missing() if models else []
            for i, (folder, name, url, size, sha) in enumerate(todo, 1):
                path = os.path.join(self.comfy, "models", folder, name)

                def tick(n: int, i=i, size=size) -> None:
                    self.progress = {"step": f"Downloading model {i} of {len(todo)}", "done_mb": n // 10**6,
                                     "total_mb": size // 10**6}
                for attempt in range(5):
                    try:
                        download(url, path, size, sha, tick)
                        break
                    except OSError as e:
                        if attempt == 4:
                            raise
                        self.log(f"Print Studio download: {e}; trying again")
                        time.sleep(5 * (attempt + 1))
            self.progress = {}
            self.log("Print Studio is set up")
        except Exception as e:  # noqa: BLE001
            self.progress = {"error": str(e)[:300]}
            self.log(f"Print Studio setup stopped: {e}")
        finally:
            self.setting_up = False

    def install_tools(self) -> None:
        if self.tools_ready():
            return
        self.progress = {"step": "Installing the 3D tools"}
        r = self._run(["--setup"], 1800)
        if r.returncode:
            raise OSError("the 3D tools didn't install: " + (r.stdout or r.stderr or "")[-250:])
        os.makedirs(os.path.dirname(self.marker), exist_ok=True)
        with open(self.marker, "w", encoding="utf-8") as f:
            f.write(" ".join(NEEDS))

    def _run(self, args: list[str], timeout: int):
        return subprocess.run([self.python, "-s", os.path.join(self.here, "og_print.py"), *args],
                              capture_output=True, text=True, timeout=timeout,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    # print checks
    def start(self, b: dict) -> tuple[int, dict]:
        printer = b.get("printer")
        try:
            height = float(b.get("height_mm") or 0)
        except (TypeError, ValueError):
            height = 0
        if printer not in MIN_WALL_MM or not 5 <= height <= 1000:
            return 400, {"error": "printer must be fdm, sla or full_color; height 5 to 1000 mm"}
        if not os.path.exists(self.python):
            return 503, {"error": "Print Studio needs the computer with ComfyUI (beast mode)."}
        url, src = str(b.get("url") or ""), None
        if url:
            if not meshy_url_ok(url):
                return 400, {"error": "only Meshy model links are accepted"}
        else:
            c = b.get("comfy") if isinstance(b.get("comfy"), dict) else {}
            src = inside(os.path.join(self.comfy, "output"), str(c.get("subfolder") or ""), str(c.get("filename") or ""))
            if not src or not src.lower().endswith(".glb") or not os.path.isfile(src):
                return 404, {"error": "that model isn't in ComfyUI's output folder"}
        with self.lock:
            if any(j["state"] == "running" for j in self.jobs.values()):
                return 409, {"error": "Another model is being checked. Try again in a minute."}
            jid = time.strftime("%Y%m%d-%H%M%S-") + os.urandom(3).hex()
            self.jobs[jid] = {"state": "running", "step": "Starting"}
        threading.Thread(target=self._check, args=(jid, url, src, height, printer), daemon=True).start()
        return 200, {"id": jid, "state": "running"}

    def _check(self, jid: str, url: str, src: str | None, height: float, printer: str) -> None:
        job, out = self.jobs[jid], os.path.join(self.out, jid)
        tmp = None
        try:
            os.makedirs(out, exist_ok=True)
            if not self.tools_ready():
                job["step"] = "Installing the 3D tools (first time only)"
                self.install_tools()
                self.progress = {}
            if url:
                job["step"] = "Fetching the model from Meshy"
                src = tmp = os.path.join(out, "source.glb")
                with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "og-drive"}),
                                            timeout=120) as r, open(tmp, "wb") as f:
                    shutil.copyfileobj(r, f, 1 << 20)
            job["step"] = "Checking and repairing"
            self._run(["--src", src or "", "--out", out, "--height-mm", str(height), "--printer", printer], JOB_TIMEOUT_S)
            with open(os.path.join(out, "report.json"), encoding="utf-8") as f:
                self.jobs[jid] = {"state": "done", "report": json.load(f)}
        except Exception as e:  # noqa: BLE001
            self.log(f"Print check failed: {e}")
            self.jobs[jid] = {"state": "done", "report": {
                "ok": False, "status": "blocked", "reasons": [f"The print check stopped: {str(e)[:200]}"], "notes": []}}
        finally:
            if tmp and os.path.exists(tmp):
                os.remove(tmp)

    def job(self, jid: str) -> dict | None:
        if not JOB_ID.match(jid):
            return None
        if jid in self.jobs:
            return {"id": jid, **self.jobs[jid]}
        try:                                                    # finished before this server restarted
            with open(os.path.join(self.out, jid, "report.json"), encoding="utf-8") as f:
                return {"id": jid, "state": "done", "report": json.load(f)}
        except (OSError, ValueError):
            return None

    def file(self, jid: str, name: str) -> tuple[str, str] | None:
        """A finished job's file, only when every check passed."""
        j = self.job(jid)
        if name not in FILES or not j or not (j.get("report") or {}).get("ok"):
            return None
        path = os.path.join(self.out, jid, name)
        return (path, FILES[name]) if os.path.isfile(path) else None


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--setup", action="store_true")
    ap.add_argument("--src")
    ap.add_argument("--out")
    ap.add_argument("--height-mm", type=float, default=100)
    ap.add_argument("--printer", default="fdm", choices=sorted(MIN_WALL_MM))
    ap.add_argument("--up", default="y", choices=["y", "z"])
    ap.add_argument("--max-faces", type=int, default=600_000)
    a = ap.parse_args(argv)
    if a.setup:
        return setup()
    if not a.src or not a.out:
        ap.error("--src and --out are needed")
    if not 5 <= a.height_mm <= 1000:
        ap.error("--height-mm must be 5 to 1000")
    try:
        rep = prepare(a.src, a.out, a.height_mm, a.printer, a.up, a.max_faces)
    except Exception as e:  # noqa: BLE001
        rep = {"ok": False, "status": "blocked", "reasons": [f"The print check stopped: {e}"], "notes": []}
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "report.json"), "w", encoding="utf-8") as fh:
        json.dump(rep, fh, indent=1)
    print(json.dumps(rep))
    return 0 if rep.get("ok") else 2


if __name__ == "__main__":
    sys.exit(main())
