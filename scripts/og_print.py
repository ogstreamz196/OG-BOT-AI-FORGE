"""OG BOT print-ready step (kit 1.9.9; the owner, 2026-12-22: "I want image to 3d printable ... it cant fail").

Turns a 3D model made from a photo (Meshy now, the RTX 5080 later) into files a 3D printer can always print,
or refuses with the reason. Nothing unprintable is ever handed out.

  python og_print.py --setup                       installs what it needs (trimesh, manifold3d, pymeshfix,
                                                   fast_simplification, networkx) into the Python running it
  python og_print.py --src MODEL --out DIR --height-mm 100 --printer h3c [--up y|z] [--max-faces 900000]

The drive server runs it with ComfyUI's own Python (beast mode). It writes DIR/report.json and, only when
every check passes, DIR/model.stl and DIR/model.3mf (millimetres, standing on the bed).

Steps: load -> stand it up (Z up) -> clean -> drop floating bits -> slim to a slicer-friendly size ->
repair holes -> prove it's a closed solid (manifold3d, the same kind of check slicers trust) -> size in mm ->
flat base -> wall thickness -> overhangs -> write STL + 3MF -> read the STL back and prove it again.
"""
from __future__ import annotations

import argparse
import base64
import contextlib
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
import zlib
from urllib.parse import urlsplit

NEEDS = ["trimesh", "networkx", "manifold3d", "pymeshfix", "fast_simplification", "scipy"]
MIN_WALL_MM = {"h3c": 1.0, "h3c_fine": 0.6, "fdm": 1.0, "sla": 0.8, "full_color": 2.0}
BED_MM = {"h3c": (330, 320, 325), "h3c_fine": (330, 320, 325)}   # Bambu Lab H3C (0.4 / 0.2 mm nozzle): Bambu Studio's own profile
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
# "Describe a change" to the photos before they become 3D (kit 1.9.15; the owner, 2026-12-22: "add a prompt along with the
# images"): FLUX.2 Klein 4B (Apache 2.0). Its text model is the one Z-Image already uses, so that file is normally there.
_KLEIN = HF + "Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/"
EDIT_MODELS = [
    ("vae", "flux2-vae.safetensors", _KLEIN + "vae/flux2-vae.safetensors", 336211292,
     "868fe7b343cc8f3a19dbcfcafbc3d5f888802be3f89bd81b65b3621a066ce8f3"),
    ("text_encoders", "qwen_3_4b.safetensors", _KLEIN + "text_encoders/qwen_3_4b.safetensors", 8044982048,
     "6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a"),
    ("diffusion_models", "flux-2-klein-4b.safetensors", _KLEIN + "diffusion_models/flux-2-klein-4b.safetensors", 7751105712,
     "ec3d4e733a771f61c052fb4856c48b336c55eaf2c65487c2a1faeb9bbda7a343"),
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


def write_3mf(path: str, v, f, palette=None, colour=None) -> None:
    """A plain 3MF (one object, millimetres) with only the standard library. Every slicer opens it. With a palette
    (["#rrggbb"]) and a palette number per face it carries colours the standard way (m:colorgroup): Bambu Studio reads
    those exactly and asks which filament is which. Don't name Bambu Studio as the application: it then skips them."""
    group = attrs = ns = ""
    paint = [""] * len(f)
    if palette:
        ns = ' xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02"'
        group = '<m:colorgroup id="2">' + "".join(f'<m:color color="{c.upper()}FF"/>' for c in palette) + "</m:colorgroup>"
        attrs = ' pid="2" pindex="0"'
        paint = [f' pid="2" p1="{int(c)}"' for c in colour]
    verts = "".join(f'<vertex x="{x:.4f}" y="{y:.4f}" z="{z:.4f}"/>' for x, y, z in v)
    tris = "".join(f'<triangle v1="{a}" v2="{b}" v3="{c}"{p}/>' for (a, b, c), p in zip(f, paint))
    model = ('<?xml version="1.0" encoding="UTF-8"?>\n'
             '<model unit="millimeter" xml:lang="en-US" '
             'xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"'
             f'{ns}>'
             '<metadata name="Application">OG BOT Forge</metadata>'
             f'<resources>{group}<object id="1" type="model"{attrs}><mesh><vertices>{verts}</vertices>'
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


def relax(v, f, times: int = 2):
    """Two light Taubin passes after slimming, which leaves facets rougher than the shape it came from (measured 2026-12-22:
    0.094 mm against 0.081; this gives 0.081 back). Only touches detail finer than a nozzle line; the size stays."""
    import numpy as np
    import scipy.sparse as sp
    v, f = np.asarray(v, dtype=np.float64), np.asarray(f)
    e = np.vstack([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]])
    w = sp.coo_matrix((np.ones(len(e)), (e[:, 0], e[:, 1])), shape=(len(v),) * 2).tocsr()
    w = ((w + w.T) > 0).astype(np.float64)
    w = sp.diags(1 / np.maximum(np.asarray(w.sum(axis=1)).ravel(), 1)) @ w
    for _ in range(times):
        v = v + 0.5 * (w @ v - v)
        v = v - 0.53 * (w @ v - v)
    return v


def refine(solid, area: float, edge: float, most: int):
    """Split long triangles (still a closed solid), so colours and textures have something to follow on flat sides.
    Gives up detail before it goes over `most` faces."""
    if solid.num_tri() >= most:
        return solid
    edge = max(edge, (area * 2.31 / most) ** 0.5)
    for _ in range(8):
        m = solid.refine_to_length(edge)
        if m.num_tri() <= most:
            return m
        edge *= 1.35
    return solid


def write_preview(path: str, mesh, faces: int = 90_000) -> None:
    """A light copy for the studio's view: spun, and painted on (colours come back per face of this file, in its order)."""
    import numpy as np
    import trimesh
    if len(mesh.faces) > faces:
        import fast_simplification
        v, f = fast_simplification.simplify(mesh.vertices.astype(np.float32), mesh.faces.astype(np.int64),
                                            target_reduction=1 - faces / len(mesh.faces))
        mesh = trimesh.Trimesh(relax(v, f), f, process=False)
    solid = to_manifold(mesh.vertices, mesh.faces)
    if solid is not None:
        v, f = from_manifold(refine(solid, float(mesh.area), 0.7, 130_000))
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
    """MeshFix (Marco Attene's): closes holes, removes self-crossings and edges shared by more than two faces.
    It keeps only the biggest piece it is given, which took all four wheels off a car (kit 1.9.49), so each piece is
    mended by itself and then they are put together again."""
    import manifold3d
    import numpy as np
    import trimesh
    whole = trimesh.Trimesh(v, f, process=False)
    parts = [p for p in whole.split(only_watertight=False) if len(p.faces) >= max(8, JUNK_SHARE * len(whole.faces))]
    if len(parts) < 2 or len(parts) > 40:
        return _meshfix(v, f)
    solids = []
    for p in parts:
        try:
            one = to_manifold(p.vertices, p.faces) or to_manifold(*_meshfix(p.vertices, p.faces))
        except Exception:  # noqa: BLE001 — a scrap too small to mend
            one = None
        if one is not None:
            solids.append(one)
    if not solids:
        return _meshfix(v, f)
    out = manifold3d.Manifold.batch_boolean(solids, manifold3d.OpType.Add)
    return from_manifold(out) if out.status() == manifold3d.Error.NoError and not out.is_empty() else _meshfix(v, f)


def _meshfix(v, f):
    import numpy as np
    import pymeshfix
    fx = pymeshfix.MeshFix(np.asarray(v, dtype=np.float64), np.asarray(f, dtype=np.int32))
    fx.repair()
    ff = np.asarray(fx.faces)
    if ff.ndim == 1:                                           # pyvista-style flat faces: [3, a, b, c, ...]
        ff = ff.reshape(-1, 4)[:, 1:]
    return np.asarray(fx.points, dtype=np.float64), ff.astype(np.int64)


def contour(field, origin, pitch: float):
    """The closed surface where a 3D grid of numbers crosses 0 (above 0 is inside), as (points, faces). Each cube is cut into
    six tetrahedra, so the result is always a proper solid, whatever the shape."""
    import numpy as np
    f = np.pad(np.asarray(field, dtype=np.float32), 1, constant_values=-1.0)
    f[f == 0] = -1e-6
    nx, ny, nz = f.shape
    inside = f > 0
    lo = hi = inside[:-1, :-1, :-1]
    step = [(a, b, c) for a in (0, 1) for b in (0, 1) for c in (0, 1)]
    for a, b, c in step[1:]:
        part = inside[a:nx - 1 + a, b:ny - 1 + b, c:nz - 1 + c]
        lo, hi = lo & part, hi | part
    cube = np.argwhere(hi & ~lo)
    if not len(cube):
        return np.zeros((0, 3)), np.zeros((0, 3), dtype=np.int64)
    base = cube[:, 0] * (ny * nz) + cube[:, 1] * nz + cube[:, 2]
    jump = {(1, 0, 0): ny * nz, (0, 1, 0): nz, (0, 0, 1): 1}
    flat, tris = f.ravel(), []
    axes = [(1, 0, 0), (0, 1, 0), (0, 0, 1)]
    for i, j, k, even in ((0, 1, 2, True), (1, 2, 0, True), (2, 0, 1, True), (0, 2, 1, False), (1, 0, 2, False), (2, 1, 0, False)):
        a = base
        b = a + jump[axes[i]]
        c = b + jump[axes[j]]
        d = c + jump[axes[k]]
        q = np.stack([a, b, c, d] if even else [a, c, b, d], 1)
        case = (flat[q] > 0) @ np.array([1, 2, 4, 8])
        for n, faces in TETRA.items():
            t = q[case == n]
            for face in faces if len(t) else ():
                tris.append(np.stack([np.sort(t[:, list(e)], 1) for e in face], 1))
    edges = np.concatenate(tris)                                # (faces, 3 corners, 2 grid points)
    key = edges[..., 0] * np.int64(f.size) + edges[..., 1]
    ids, index = np.unique(key.ravel(), return_inverse=True)
    p, q = ids // f.size, ids % f.size
    at = lambda n: np.stack([n // (ny * nz), n // nz % ny, n % nz], 1).astype(np.float64)  # noqa: E731
    t = np.clip(flat[p] / (flat[p] - flat[q]), 0.02, 0.98)[:, None]
    pts = (at(p) * (1 - t) + at(q) * t - 1) * pitch + np.asarray(origin)
    return pts, index.reshape(-1, 3)


# Which way the surface cuts a tetrahedron (corners 0-3), for every mix of corners inside (bit n = corner n): facing outwards.
TETRA = {
    1: [((0, 1), (0, 2), (0, 3))], 14: [((0, 1), (0, 3), (0, 2))],
    2: [((1, 0), (1, 3), (1, 2))], 13: [((1, 0), (1, 2), (1, 3))],
    4: [((2, 0), (2, 1), (2, 3))], 11: [((2, 0), (2, 3), (2, 1))],
    8: [((3, 0), (3, 2), (3, 1))], 7: [((3, 0), (3, 1), (3, 2))],
    3: [((0, 2), (0, 3), (1, 3)), ((0, 2), (1, 3), (1, 2))], 12: [((0, 2), (1, 3), (0, 3)), ((0, 2), (1, 2), (1, 3))],
    5: [((0, 1), (2, 1), (2, 3)), ((0, 1), (2, 3), (0, 3))], 10: [((0, 1), (2, 3), (2, 1)), ((0, 1), (0, 3), (2, 3))],
    9: [((0, 1), (0, 2), (3, 2)), ((0, 1), (3, 2), (3, 1))], 6: [((0, 1), (3, 2), (0, 2)), ((0, 1), (3, 1), (3, 2))],
}


REBUILD_CELLS = 260        # how fine the grid is when a surface has to be rebuilt


def rebuild(mesh):
    """The last way to close a surface that nothing else could: fill it in on a fine 3D grid. None when nothing is left."""
    import numpy as np
    import trimesh
    from scipy import ndimage
    pitch = float(mesh.extents.max()) / REBUILD_CELLS
    if pitch <= 0:
        return None
    pad = 5
    pts, _ = trimesh.sample.sample_surface(mesh, int(min(4_000_000, 6 * mesh.area / pitch ** 2 + 1000)), seed=7)
    pts = np.vstack([pts, mesh.vertices])
    origin = mesh.bounds[0] - pad * pitch
    shape = np.ceil(mesh.extents / pitch).astype(int) + 2 * pad + 1
    grid = np.zeros(shape, dtype=bool)
    grid[tuple(np.clip(((pts - origin) / pitch).round().astype(int), 0, shape - 1).T)] = True
    away = ndimage.distance_transform_edt(~grid).astype(np.float32)
    full = grid
    for reach in (3, 8, 16):                                    # bridge small gaps first, bigger ones only if it still leaks
        wide = ndimage.binary_fill_holes(np.pad(away <= reach, reach + 1))
        k = reach + 1
        full = (ndimage.distance_transform_edt(wide) > reach)[k:-k, k:-k, k:-k] | grid
        if full.sum() > 3 * grid.sum():
            break
    soft = ndimage.gaussian_filter(full.astype(np.float32), 0.8) - 0.4
    v, f = contour(soft, origin, pitch)
    return to_manifold(v, f) if len(f) else None


def thicken(mesh, solid, min_wall: float, samples: int = 120_000):
    """Add material only where walls are thinner than the printer can make: a round bead along the middle of each thin spot.
    Everything else keeps its exact surface. None when it didn't work."""
    import manifold3d
    import numpy as np
    import trimesh
    from scipy import ndimage
    from scipy.spatial import cKDTree
    pts, idx = trimesh.sample.sample_surface(mesh, samples, seed=11)
    inward = -mesh.face_normals[idx]
    seg = float(mesh.scale) * 2
    mid = []
    for p, d in zip(pts, inward):
        hits = solid.ray_cast(tuple(p + d * 1e-4), tuple(p + d * seg))
        if hits and hits[0].distance * seg < min_wall * 1.05:
            mid.append(p + d * hits[0].distance * seg / 2)
    if not mid:
        return None
    mid = np.asarray(mid)
    radius = min_wall * 0.68
    pitch = max(min_wall * 0.4, (float(np.prod(np.ptp(mid, axis=0) + 4 * min_wall)) / 40e6) ** (1 / 3))
    origin = mid.min(0) - radius - 2 * pitch
    shape = np.ceil((np.ptp(mid, axis=0) + 2 * radius) / pitch).astype(int) + 5
    seed = np.zeros(shape, dtype=bool)
    seed[tuple(((mid - origin) / pitch).round().astype(int).T)] = True
    near = np.argwhere(ndimage.binary_dilation(seed, iterations=int(np.ceil(radius / pitch)) + 1, structure=np.ones((3, 3, 3), dtype=bool)))
    field = np.full(shape, -1.0, dtype=np.float32)
    field[tuple(near.T)] = (radius - cKDTree(mid).query(near * pitch + origin, workers=-1)[0]).astype(np.float32)
    v, f = contour(field, origin, pitch)
    bead = to_manifold(v, f) if len(f) else None
    if bead is None:
        return None
    if hasattr(bead, "simplify"):
        bead = bead.simplify(min_wall * 0.04)
    out = (solid + bead).trim_by_plane((0, 0, 1), 0.0)           # still flat on the bed
    return out if out.status() == manifold3d.Error.NoError and not out.is_empty() else None


def join_parts(solid, min_wall: float, size: float):
    """Pin pieces that float just off the model onto it (kit 1.9.49: a car's back wheel printed loose, 0.65 mm from its axle,
    and still counted as ready). Returns (solid, joined, loose): `loose` pieces were too far away to be part of it."""
    import manifold3d
    import numpy as np
    import trimesh
    from scipy.spatial import cKDTree
    parts = sorted(solid.decompose(), key=lambda m: -m.volume())
    if not 1 < len(parts) <= 40:
        return solid, 0, max(0, len(parts) - 1) if len(parts) > 40 else 0
    reach, r = max(2.0, 0.03 * size), max(0.9, min_wall * 0.9)

    def points(m):
        t = trimesh.Trimesh(*from_manifold(m), process=False)
        return np.asarray(trimesh.sample.sample_surface(t, 20_000, seed=5)[0])

    done, waiting, joined = [parts[0]], [(p, points(p)) for p in parts[1:]], 0
    body = points(parts[0])
    while waiting:
        tree = cKDTree(body)
        gaps = [tree.query(pts) for _, pts in waiting]
        k = int(np.argmin([d.min() for d, _ in gaps]))        # nearest first: a hub cap joins the wheel, not the car
        d, at = gaps[k]
        if d.min() > reach:
            break
        piece, pts = waiting.pop(k)
        close = np.argsort(d)
        close = close[d[close] <= d.min() + 0.6]
        pins: list = []
        for i in close:                                        # a few pins, spread out, so it can't snap off or turn
            if len(pins) >= 8:
                break
            if all(np.linalg.norm(pts[i] - pts[j]) > 2.5 * r for j in pins):
                pins.append(int(i))
        ball = manifold3d.Manifold.sphere(r, 16)
        for i in pins:
            a, b = body[at[i]], pts[i]
            way = (b - a) / max(float(np.linalg.norm(b - a)), 1e-6)
            done.append(manifold3d.Manifold.batch_hull([ball.translate(tuple(a - way * r)), ball.translate(tuple(b + way * r))]))
        done.append(piece)
        body = np.vstack([body, pts])
        joined += 1
    out = manifold3d.Manifold.batch_boolean(done + [p for p, _ in waiting], manifold3d.OpType.Add)
    out = out.trim_by_plane((0, 0, 1), 0.0)                    # still flat on the bed
    if out.status() != manifold3d.Error.NoError or out.is_empty():
        return solid, 0, len(parts) - 1
    return out, joined, len(waiting)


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


def too_big(size, printer: str):
    """None when it fits the printer, else (the share that would fit, why). A quarter turn on the bed is allowed. Pure."""
    bed = BED_MM.get(printer)
    if not bed:
        return None
    x, y, z = (float(n) for n in size)
    fit = min(bed[2] / z, max(min(bed[0] / x, bed[1] / y), min(bed[0] / y, bed[1] / x)))
    if fit >= 1:
        return None
    return fit, f"{x:.0f} × {y:.0f} × {z:.0f} mm is bigger than the printer ({bed[0]} × {bed[1]} × {bed[2]} mm). Make it smaller."


# ── What it really is (kit 1.9.42; the owner, 2026-12-24: "It squashed the crap out of what was originally a smart car") ──
# One photo can't show how deep a thing is, so the shape model guesses it. The studio's vision model names the object and its
# real size; the finished shape is then held to those proportions, and every try is held against the photos.
FIT_LIMIT = (0.55, 1.8)      # a side further out than this isn't squashed, it's the wrong shape
FIT_SLACK = {"width": 0.15, "length": 0.08}  # mirrors and arms make the width less certain than the length
SIDES = ("front", "left", "back", "right")   # a quarter turn apart, like VIEWS in src/lib/print3d.ts


def read_real(b) -> list | None:
    """[width, length, height] of the real object in mm, or None when it isn't usable. Pure + tested."""
    try:
        w, d, h = (float(x) for x in b)
    except (TypeError, ValueError):
        return None
    if not all(0.1 <= x <= 1e6 for x in (w, d, h)) or max(w, d, h) / min(w, d, h) > 40:
        return None
    return [w, d, h]


def read_sizes(b) -> list:
    """One size [w, l, h] (typed by the owner: believed) or several (the AI's answers: weighed). Unusable ones are dropped. Pure."""
    if not isinstance(b, (list, tuple)):
        return []
    many = b if b and isinstance(b[0], (list, tuple)) else [b]
    return [r for r in map(read_real, many[:4]) if r]


def settle_size(sizes: list, seen: tuple) -> list:
    """The proportions to build to, [width, length, 1]. One size is taken as it is. The AI's own answers can be a quarter out
    for an unusual object (measured on a Smart ForTwo), so with several the middle vote wins, and what was `seen`
    (width / height, length / height; None when unknown) is one of the votes. Pure + tested."""
    from statistics import median
    out = []
    for i in (0, 1):
        votes = [r[i] / r[2] for r in sizes]
        if len(sizes) > 1 and seen[i]:
            votes.append(float(seen[i]))
        out.append(float(median(votes)))
    return [*out, 1.0]


def fit_real(size, sizes: list, posed: bool) -> tuple:
    """((x, y) stretch, wrong) that gives a shape of `size` (x, y, z) its real proportions, height kept.
    `posed`: the front is known to face -y; otherwise the quarter turn that needs less stretching is taken. Pure + tested."""
    import math
    x, y, z = (max(float(v), 1e-9) for v in size)

    def need(turned: bool) -> tuple:
        w, d, _ = settle_size(sizes, (y / z, x / z) if turned else (x / z, y / z))
        return (d if turned else w) * z / x, (w if turned else d) * z / y

    a, b = need(False), need(True)
    cost = lambda f: abs(math.log(f[0])) + abs(math.log(f[1]))  # noqa: E731
    turned = not posed and cost(b) < cost(a) - 0.1
    fx, fy = b if turned else a
    slack = (FIT_SLACK["length"], FIT_SLACK["width"]) if turned else (FIT_SLACK["width"], FIT_SLACK["length"])
    wrong = not all(FIT_LIMIT[0] <= f <= FIT_LIMIT[1] for f in (fx, fy))
    keep = [1.0 if abs(f - 1) <= s else min(FIT_LIMIT[1], max(FIT_LIMIT[0], f)) for f, s in zip((fx, fy), slack)]
    return (keep[0], keep[1]), wrong


def square_up(v):
    """How far (radians) to turn a shape about z so its sides line up with the bed, 0 when it already does. A car photographed
    at an angle can come out standing at that angle."""
    import numpy as np
    from scipy.spatial import ConvexHull
    p = np.asarray(v)[:, :2]
    p = p[ConvexHull(p).vertices]
    e = np.diff(np.vstack([p, p[:1]]), axis=0)
    best = (float(np.ptp(p[:, 0]) * np.ptp(p[:, 1])), 0.0)
    was = best[0]
    for a in np.unique(np.round(np.mod(np.arctan2(e[:, 1], e[:, 0]), np.pi / 2), 4)):
        t = -a if a <= np.pi / 4 else np.pi / 2 - a
        c, s = np.cos(t), np.sin(t)
        q = p @ np.array([[c, s], [-s, c]])
        area = float(np.ptp(q[:, 0]) * np.ptp(q[:, 1]))
        if area < best[0]:
            best = (area, float(t))
    return best[1] if best[0] < 0.93 * was else 0.0


CAR_SHAPE = (1.35, 3.6)      # length / width of real cars runs from about 1.6 (Smart) to 3; mirrors and rough edges need room
WHEEL_GAP = 0.05             # a wheel this share of the car's height off the ground isn't standing on it


def car_faults(v) -> list:
    """Why this doesn't look like a car standing on its wheels: [] when it does. `v`: points, z up, sides square with the bed.
    The print test (2026-12-25) passed a muscle car that stood diagonally, nose down, its back wheels in the air. Pure + tested."""
    import numpy as np
    v = np.asarray(v)
    size = np.ptp(v, axis=0)
    long, wide = (0, 1) if size[0] >= size[1] else (1, 0)
    share = float(size[long] / max(size[wide], 1e-9))
    if not CAR_SHAPE[0] <= share <= CAR_SHAPE[1]:
        return [f"The car came out twisted: it's {share:.1f} times as long as it is wide, and real cars are about 1.6 to 3 times."]
    low = v[v[:, 2] < v[:, 2].min() + WHEEL_GAP * size[2]]
    mid = (v.max(0) + v.min(0)) / 2
    off = sum(1 for a in (-1, 1) for b in (-1, 1)
              if not ((np.sign(low[:, long] - mid[long]) == a) & (np.sign(low[:, wide] - mid[wide]) == b)).any())
    return [f"{off} of the car's 4 wheels {'is' if off == 1 else 'are'} missing or off the ground."] if off else []


def outline(v, f, turn: int, n: int = 64):
    """(n x n grid of where the shape is, width / height) seen from one side (`turn` as in SIDES)."""
    import numpy as np
    from scipy import ndimage
    v = np.asarray(v)
    right = ((1, 0), (0, 1), (-1, 0), (0, -1))[turn % 4]
    x, z = v[:, 0] * right[0] + v[:, 1] * right[1], v[:, 2]
    w, h = max(float(np.ptp(x)), 1e-9), max(float(np.ptp(z)), 1e-9)
    u = np.stack([(x - x.min()) / w, (z.max() - z) / h], axis=1)
    t = u[np.asarray(f)]
    grid = np.zeros((n, n), bool)
    # Points spread over every triangle, more on the big ones, so flat sides fill in too.
    span = (t.max(1) - t.min(1)).max(1) * n
    for lo, hi, k in ((0, 1, 1), (1, 4, 6), (4, 16, 20), (16, 1e9, 2 * n)):
        some = t[(span >= lo) & (span < hi)]
        if not len(some):
            continue
        g = np.array([(i, j) for i in range(k + 1) for j in range(k + 1 - i)], float) / k
        if len(some) * len(g) > 6_000_000:
            g = g[:: max(1, len(some) * len(g) // 6_000_000)]
        for a, b in g:
            q = some[:, 0] + a * (some[:, 1] - some[:, 0]) + b * (some[:, 2] - some[:, 0])
            c = np.minimum((q * n).astype(int), n - 1)
            grid[c[:, 1], c[:, 0]] = True
    return ndimage.binary_closing(np.pad(grid, 2), iterations=1)[2:-2, 2:-2] | grid, w / h


def photo_match(v, f, folder: str) -> float | None:
    """How well the shape's outline fits the cut-out photos in `folder` (view-<side>.png), 0 to 1. Same sum as compareOutline."""
    import numpy as np
    from PIL import Image
    marks = []
    for turn, side in enumerate(SIDES):
        path = os.path.join(folder, f"view-{side}.png")
        if not os.path.isfile(path):
            continue
        with Image.open(path) as im:
            alpha = im.convert("RGBA").getchannel("A")
        grid, ra = outline(v, f, turn)
        rb = alpha.width / alpha.height
        n = grid.shape[0]
        seen = np.asarray(alpha.resize((n, n), Image.BILINEAR)) > 127
        both, any_ = int((grid & seen).sum()), int((grid | seen).sum())
        marks.append(both / max(1, any_) * min(ra / rb, rb / ra))
    return round(sum(marks) / len(marks), 3) if marks else None


def prepare(src: str, out: str, height_mm: float, printer: str, up: str = "y", max_faces: int = 900_000,
            real: list | None = None, posed: bool = False, views: str = "", car: bool = False) -> dict:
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

    # Slim to a size slicers handle well. Detail kept far below what a printer can show.
    if len(mesh.faces) > max_faces:
        import fast_simplification
        reduce = 1 - max_faces / len(mesh.faces)
        vs, fs = fast_simplification.simplify(mesh.vertices.astype(np.float32), mesh.faces.astype(np.int64),
                                              target_reduction=reduce)
        slim = trimesh.Trimesh(relax(vs, fs), fs, process=True)
        if to_manifold(slim.vertices, slim.faces) is not None or to_manifold(mesh.vertices, mesh.faces) is None:
            mesh = slim
            rep["notes"].append(f"Slimmed from {rep['faces_in']:,} to {len(mesh.faces):,} faces (no visible change).")
        else:
            rep["notes"].append("Kept full detail: slimming would have opened the surface.")

    solid = to_manifold(mesh.vertices, mesh.faces)
    if solid is None:
        raw = mesh.copy()
        trimesh.repair.fix_normals(mesh)
        fv, ff = meshfix(mesh.vertices, mesh.faces)
        mesh = trimesh.Trimesh(fv, ff, process=True)
        solid = to_manifold(mesh.vertices, mesh.faces)
        rep["notes"].append("Closed holes and fixed the surface so it's one solid.")
        rep["repaired"] = True
    if solid is None:
        # The owner, 24 Dec: a print stopped here. Fill it in on a grid instead of giving up.
        solid = rebuild(raw)
        if solid is None:
            return block("The surface couldn't be closed into a solid. Try a clearer photo of the whole object.")
        mesh = trimesh.Trimesh(*from_manifold(solid), process=False)
        rep["notes"].append("The surface had gaps that couldn't be patched, so it was filled in and rebuilt as one solid. The finest details are softer.")
        rep["rebuilt"] = True

    # The real object's proportions, when the studio knows what it is.
    sizes = read_sizes(real)
    if (sizes or car) and not posed:
        import math
        turn = square_up(mesh.vertices)
        if turn:
            solid = solid.rotate((0, 0, math.degrees(turn)))
            rep["notes"].append("Turned it to face straight on.")
    if sizes:
        b = solid.bounding_box()
        (fx, fy), wrong = fit_real([b[3] - b[0], b[4] - b[1], b[5] - b[2]], sizes, posed)
        if (fx, fy) != (1.0, 1.0):
            solid = solid.scale((fx, fy, 1.0))
            rep["fitted"] = [round(fx, 3), round(fy, 3)]
            rep["notes"].append("Its proportions were off, so it was set back to the real object's.")
        if wrong:
            rep["wrong_shape"] = True
            rep["notes"].append("This shape was far from the real object's proportions. Check it closely.")

    # Size in millimetres, centred, standing on the bed.
    lo, hi = solid.bounding_box()[:3], solid.bounding_box()[3:]
    h = hi[2] - lo[2]
    if h <= 0:
        return block("The model is flat.")
    s = height_mm / h
    solid = solid.translate((-(lo[0] + hi[0]) / 2, -(lo[1] + hi[1]) / 2, -lo[2])).scale((s, s, s))

    # Pieces floating just off the model (a wheel, a mirror) would print loose: pin them on.
    solid, joined, loose = join_parts(solid, min_wall, float(max(np.subtract(solid.bounding_box()[3:], solid.bounding_box()[:3]))))
    if joined:
        rep["joined"] = joined
        rep["notes"].append(f"Joined {joined} loose part{'s' if joined > 1 else ''} to the model, so nothing prints separately.")
    if loose:
        rep["loose_parts"] = loose
        rep["notes"].append(f"{loose} part{'s stand' if loose > 1 else ' stands'} apart from the rest and will print separately. Check that's right.")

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

    if car:
        faults = car_faults(mesh.vertices)
        if faults:
            rep["wrong_shape"] = True
            return block(faults[0] + " Add a photo of its side or back, then make it again.")

    big = too_big(mesh.extents, printer)
    if big:
        rep["max_height_mm"] = int(height_mm * big[0])
        return block(big[1])

    # Wall thickness.
    t = wall_thickness(mesh, solid)
    if len(t):
        thin = float((t < min_wall).mean())
        rep["thin_share"] = round(thin, 3)
        rep["thinnest_mm"] = round(float(np.percentile(t, 2)), 2)
        if thin > THIN_LIMIT:
            # The owner, 24 Dec: "17% of it is thinner than 1.0 mm" stopped a print. Make those parts sturdy instead.
            sturdy = thicken(mesh, solid, min_wall)
            if sturdy is not None:
                m2 = trimesh.Trimesh(*from_manifold(sturdy), process=False)
                t2 = wall_thickness(m2, sturdy)
                thin2 = float((t2 < min_wall * 0.95).mean()) if len(t2) else 1.0
                if m2.is_watertight and thin2 <= THIN_LIMIT and not too_big(m2.extents, printer):
                    rep["notes"].append(f"{thin:.0%} of it was thinner than {min_wall} mm, so those parts were thickened to print properly.")
                    rep["thickened"] = round(thin, 3)
                    mesh, solid, t, thin = m2, sturdy, t2, thin2
                    rep.update(size_mm=[round(float(x), 1) for x in mesh.extents], volume_cm3=round(float(solid.volume()) / 1000, 2),
                               faces_out=int(len(mesh.faces)), thin_share=round(thin, 3), thinnest_mm=round(float(np.percentile(t, 2)), 2))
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
    if views:
        try:
            match = photo_match(mesh.vertices, mesh.faces, views)
            if match is not None:
                rep["match"] = match
        except Exception as e:  # noqa: BLE001 — the print is fine, only the comparison didn't work
            rep["match_error"] = str(e)[:120]
    rep.update(ok=True, status="ready", files=["model.stl", "model.3mf"], seconds=round(time.time() - t0, 1))
    return rep


# ── Colour, texture and base (kit 1.9.15; the owner, 2026-12-22: "Allow me to add colour texture and base") ──
# The studio shows it live and sends: a palette, a palette number for every face of preview.stl, the base's outline and
# the name's letters (polygons in mm). This always starts again from the job's checked model.stl, so restyling never adds up.
FINISHES = ("ribs", "ripple", "dimples", "diamond", "rough")
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
SINK = 0.4                 # how deep the model sits in its base, and the name in the base's top, so they print as one


def finish_height(kind: str, p, size: float):
    """The pattern's height (0..1) at points p (mm). The studio's preview (FINISH_GLSL) uses the same formulas."""
    import numpy as np
    k = 2 * np.pi / size
    x, y, z = p[:, 0] * k, p[:, 1] * k, p[:, 2] * k
    if kind == "ribs":
        return 0.5 + 0.5 * np.sin(z)
    if kind == "ripple":
        return np.clip(0.5 + (np.sin(x) * np.cos(y) + np.sin(y) * np.cos(z) + np.sin(z) * np.cos(x)) / 3, 0, 1)
    if kind == "dimples":
        return 1 - np.clip((np.cos(x) + np.cos(y) + np.cos(z)) / 1.8, 0, 1)
    if kind == "diamond":
        return np.abs(np.sin((x + y + z) / 2) * np.sin((x + y - z) / 2))
    a = np.sin(1.7 * x + 1.3 * np.sin(1.1 * y + z)) + np.sin(1.9 * y + 1.7 * np.sin(1.3 * z + x)) \
        + np.sin(2.3 * z + 1.1 * np.sin(1.7 * x + y))
    return np.clip(0.5 + a / 6, 0, 1)


def read_style(b: dict) -> dict | str:
    """Check what the studio sent; the cleaned style, or what's wrong with it. Pure (standard library only)."""
    def num(v, lo: float, hi: float) -> float:
        n = float(v)
        if not lo <= n <= hi:
            raise ValueError
        return n

    def ring(v, most: int) -> list:
        if not isinstance(v, list) or not 3 <= len(v) <= most:
            raise ValueError
        return [[num(p[0], -1000, 1000), num(p[1], -1000, 1000)] for p in v]
    try:
        pal = b["palette"]
        if not isinstance(pal, list) or not 1 <= len(pal) <= 16 or not all(isinstance(c, str) and HEX.match(c) for c in pal):
            return "Pick 1 to 16 colours."
        last = len(pal) - 1
        out: dict = {"palette": pal, "paint": None, "base": None, "text": None, "finish": None}
        if b.get("paint"):
            z = zlib.decompressobj()
            raw = z.decompress(base64.b64decode(str(b["paint"]), validate=True), 2_000_000)
            if z.unconsumed_tail or not raw or max(raw) > last:
                raise ValueError
            out["paint"] = raw
        if b.get("base"):
            d = b["base"]
            foot, top = ring(d["outline"], 256), ring(d["top"], 256)
            out["base"] = {"outline": foot, "top": top, "thickness": num(d["thickness"], 1, 30),
                           "bevel": num(d.get("bevel", 0), 0, 5), "colour": int(num(d["colour"], 0, last))}
            if out["base"]["bevel"] > out["base"]["thickness"] - 0.5:
                raise ValueError
        if b.get("text"):
            d = b["text"]
            if not out["base"] or not isinstance(d["polys"], list) or not 1 <= len(d["polys"]) <= 200:
                raise ValueError
            out["text"] = {"polys": [ring(p, 400) for p in d["polys"]], "rise": num(d["rise"], 0.4, 3),
                           "colour": int(num(d["colour"], 0, last))}
        if b.get("finish"):
            d = b["finish"]
            if d["kind"] not in FINISHES:
                raise ValueError
            out["finish"] = {"kind": d["kind"], "depth": num(d["depth"], 0.1, 1.5), "size": num(d["size"], 2, 40),
                             "colour": int(num(d.get("colour", -1), -1, last))}
        return out
    except (KeyError, TypeError, ValueError, IndexError, zlib.error):
        return "Those colour, texture or base settings can't be used."


def nearest_colour(src, colours, pts, normals):
    """The colour of the closest painted face that looks the same way (so a thin wall's far side never bleeds through)."""
    import numpy as np
    from scipy.spatial import cKDTree
    dist, idx = cKDTree(src.triangles_center).query(pts, k=min(8, len(src.faces)))
    if idx.ndim == 1:
        dist, idx = dist[:, None], idx[:, None]
    same = np.einsum("ijk,ik->ij", src.face_normals[idx], normals) > 0.2
    best = np.where(same, dist, dist + 1e6).argmin(axis=1)
    return colours[idx[np.arange(len(idx)), best]]


def load_exact(path: str):
    """An STL with points joined only where they're exactly equal; the faces keep their order."""
    import numpy as np
    import trimesh
    raw = trimesh.load(path, force="mesh", process=False)
    pts, inv = np.unique(raw.triangles.reshape(-1, 3).astype(np.float32), axis=0, return_inverse=True)
    return trimesh.Trimesh(pts.astype(np.float64), inv.reshape(-1, 3), process=False)


def apply_style(src_dir: str, style: dict, out: str, printer: str) -> dict:
    """The job's checked model + texture + base + name -> one closed solid, coloured, checked again like the first time."""
    import manifold3d
    import numpy as np
    import trimesh
    t0 = time.time()
    rep: dict = {"ok": False, "status": "blocked", "styled": True, "reasons": [], "notes": [], "printer": printer}

    def block(msg: str) -> dict:
        rep["reasons"].append(msg)
        return rep

    s = read_style(style)
    if isinstance(s, str):
        return block(s)
    mesh = load_exact(os.path.join(src_dir, "model.stl"))
    solid = to_manifold(mesh.vertices, mesh.faces)
    if solid is None:
        return block("The checked model couldn't be opened again. Make it once more.")
    painted, colours = None, None
    if s["paint"]:
        painted = load_exact(os.path.join(src_dir, "preview.stl"))
        colours = np.frombuffer(s["paint"], dtype=np.uint8).astype(np.int64)
        if len(colours) != len(painted.faces):
            return block("The colours don't belong to this model. Open it again and repeat them.")

    fin = s["finish"]
    if painted is not None or fin:
        solid = refine(solid, float(mesh.area), min(0.7, fin["size"] / 8) if fin else 0.7, 1_600_000)
    if fin:
        v, f = from_manifold(solid)
        m = trimesh.Trimesh(v, f, process=False)
        lift = finish_height(fin["kind"], v, fin["size"]) * fin["depth"] * np.clip(v[:, 2] / 1.5, 0, 1)
        if fin["colour"] >= 0:
            at = nearest_colour(painted, colours, v, m.vertex_normals) if painted is not None else np.zeros(len(v))
            lift = np.where(at == fin["colour"], lift, 0)
        bumpy = to_manifold(v + m.vertex_normals * lift[:, None], f)
        if bumpy is None:
            return block("That texture doesn't work on this shape. Try a shallower one.")
        solid = bumpy

    solid = solid.as_original()
    part = {solid.original_id(): -1}
    pieces, up = [solid], 0.0
    if s["base"]:
        b = s["base"]
        t = b["thickness"]
        pts = [(x, y, 0) for x, y in b["outline"]] + [(x, y, t - b["bevel"]) for x, y in b["outline"]] + [(x, y, t) for x, y in b["top"]]
        slab = manifold3d.Manifold.hull_points(np.asarray(pts, dtype=np.float64)).as_original()
        up = t - SINK
        solid = solid.translate((0, 0, up))
        if (solid ^ slab).volume() < 0.5:
            return block("The model doesn't touch the base. Make the base bigger.")
        part[slab.original_id()] = b["colour"]
        pieces = [solid, slab]
        if s["text"]:
            d = s["text"]
            letters = manifold3d.CrossSection()
            for p in d["polys"]:                               # inside another outline = a hole (o, a, B)
                q = np.asarray(p, dtype=np.float64)
                turn = float(np.sum(q[:, 0] * np.roll(q[:, 1], -1) - np.roll(q[:, 0], -1) * q[:, 1]))
                one = manifold3d.CrossSection([q if turn > 0 else q[::-1]])
                letters = (letters - one) + (one - letters)
            name = manifold3d.Manifold.extrude(letters, SINK + d["rise"]).translate((0, 0, t - SINK)).as_original()
            if name.is_empty():
                return block("That name can't be made into letters.")
            if (name - slab.translate((0, 0, d["rise"] + SINK)) - slab).volume() > 0.02 * name.volume():
                return block("The name hangs over the edge of the base. Make the base bigger.")
            part[name.original_id()] = d["colour"]
            pieces.append(name)
    whole = manifold3d.Manifold.batch_boolean(pieces, manifold3d.OpType.Add) if len(pieces) > 1 else solid
    raw = whole.to_mesh()
    v, f = from_manifold(whole)
    mesh = trimesh.Trimesh(v, f, process=False)
    face = np.full(len(f), -1, dtype=np.int64)               # which piece each face came from
    runs, ids = np.asarray(raw.run_index) // 3, np.asarray(raw.run_original_id)
    for a, b_, i in zip(runs[:-1], runs[1:], ids):
        face[a:b_] = part.get(int(i), -1)
    own = face < 0
    if painted is not None:
        face[own] = nearest_colour(painted, colours, mesh.triangles_center[own] - (0, 0, up), mesh.face_normals[own])
    else:
        face[own] = 0

    big = too_big(mesh.extents, printer)
    if big:
        return block(big[1])
    os.makedirs(out, exist_ok=True)
    stl = os.path.join(out, "model.stl")
    for attempt in range(2):
        mesh.export(stl)
        if slicer_ok(stl):
            break
        if attempt == 0:
            fv, ff = meshfix(mesh.vertices, mesh.faces)
            fixed = trimesh.Trimesh(fv, ff, process=True)
            face = nearest_colour(mesh, face, fixed.triangles_center, fixed.face_normals)
            mesh = fixed
    else:
        os.remove(stl)
        return block("With these settings the file didn't pass the final check. Try a shallower texture or a different base.")

    # Only the colours really used go in the file, the biggest first (it becomes the object's own filament).
    area = np.zeros(len(s["palette"]))
    np.add.at(area, face, mesh.area_faces)
    names: list[str] = []
    to = np.zeros(len(area), dtype=np.int64)
    for i in np.argsort(-area, kind="stable"):
        if area[i] > 0:
            c = s["palette"][i].lower()
            if c not in names:
                names.append(c)
            to[i] = names.index(c)
    write_3mf(os.path.join(out, "model.3mf"), mesh.vertices, mesh.faces, names, to[face])
    rep.update(ok=True, status="ready", colours=names, size_mm=[round(float(x), 1) for x in mesh.extents],
               volume_cm3=round(float(mesh.volume) / 1000, 2), faces_out=int(len(mesh.faces)),
               files=["model.stl", "model.3mf"], seconds=round(time.time() - t0, 1))
    return rep


# ── The print desk: what the drive server uses (standard library only) ─────────────────────────────
FILES = {"model.stl": "model/stl", "model.3mf": "model/3mf", "preview.stl": "model/stl",
         **{f"view-{s}.png": "image/png" for s in SIDES}}  # the cut-out photos: the studio paints the model from them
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


# ── Kit 1.9.28: the Pocket makes the whole model itself (the owner, 2026-12-24: "Jobs from my phone should get sent to
# laptop to be processed"). The studio uploads the photos and sends the recipe; nothing more is asked of the phone.
COMFY = "http://127.0.0.1:8188"
MAKE_NAME = re.compile(r"^og-print-[0-9a-z]{4,16}-(front|right|back|left|top)(-cut)?\.png$")
REQUEST_ID = re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}(-r\d{1,3})?")  # a start from the job list (og_queue.request_of)
REQUESTS_KEPT = 200


def mask_box(on, w: int, h: int):
    """Where the object is in a mask (a w*h grid of booleans, numpy). None when nothing or everything. Like maskBox."""
    n = int(on.sum())
    if n < w * h * 0.005 or n > w * h * 0.98:
        return None
    import numpy as np
    ys, xs = np.nonzero(on)
    return {"x": int(xs.min()), "y": int(ys.min()), "w": int(xs.max() - xs.min() + 1), "h": int(ys.max() - ys.min() + 1)}


def touches_edge(b: dict, w: int, h: int) -> bool:
    m = max(2, round(min(w, h) * 0.004))
    return b["x"] < m or b["y"] < m or b["x"] + b["w"] > w - m or b["y"] + b["h"] > h - m


def frame_views(boxes: list[dict], size: int = 1024, pad: float = 1.1) -> list[dict]:
    """Same framing as frameViews in src/lib/print3d.ts: square, centred, one scale for every view. Pure + tested."""
    widest = max([1.0] + [b["w"] / b["h"] for b in boxes])
    tall = size / pad / widest
    out = []
    for b in boxes:
        scale = tall / b["h"]
        out.append({"scale": scale, "dx": size / 2 - (b["x"] + b["w"] / 2) * scale, "dy": size / 2 - (b["y"] + b["h"] / 2) * scale})
    return out


def cut_photos(items: list[dict]) -> dict:
    """items: {photo, mask, out, label}. Writes each object cut out on black, framed for the shape model.
    Returns {ok, notes} or {ok: False, error}. Needs PIL + numpy (ComfyUI's own Python)."""
    import numpy as np
    from PIL import Image, ImageOps
    photos, masks, boxes, notes, real = [], [], [], [], None
    for it in items:
        photo = Image.open(it["photo"]).convert("RGB")
        mask = Image.open(it["mask"]).convert("L").resize(photo.size, Image.BILINEAR)
        if it.get("mirror"):  # the other side of something the same on both sides
            photo, mask = ImageOps.mirror(photo), ImageOps.mirror(mask)
        w, h = photo.size
        box = mask_box(np.asarray(mask) > 127, w, h)
        side = str(it.get("label") or "").lower()
        if not box:
            return {"ok": False, "error": f"The object doesn't stand out in the {side} photo. Use a plain background and fill the frame with it."}
        if touches_edge(box, w, h):
            notes.append(f"The object reaches the edge of the {side} photo, so that part may come out cut off.")
        photos.append(photo)
        masks.append(mask)
        boxes.append(box)
        if not it.get("drawn") and max(box["w"], box["h"]) < 900:
            notes.append(f"The object is only {max(box['w'], box['h'])} pixels big in the {side} photo, so fine detail is lost. "
                         "Take it closer, or send the original file instead of a chat copy.")
    sizes = read_sizes(items[0].get("sizes"))
    if sizes:  # the sides themselves say how wide and long it is for its height
        def seen(sides: tuple) -> float | None:
            r = [b["w"] / b["h"] for it, b in zip(items, boxes) if it.get("side") in sides]
            return sum(r) / len(r) if r else None
        real = settle_size(sizes, (seen(("front", "back")), seen(("left", "right"))))
    for i, it in enumerate(items):
        photo, mask, box, side = photos[i], masks[i], boxes[i], str(it.get("label") or "").lower()
        w, h = photo.size
        if it.get("drawn") and real:  # a side the AI drew: give it the real object's width for its height
            want = real[0 if it.get("side") in ("front", "back") else 1] / (box["w"] / box["h"])
            if not FIT_LIMIT[0] <= want <= FIT_LIMIT[1] and not it.get("last"):
                return {"ok": False, "redraw": True, "error": f"The drawn {side} view didn't look like the object."}
            want = min(FIT_LIMIT[1], max(FIT_LIMIT[0], want))
            if abs(want - 1) > 0.04:
                size = (max(8, round(w * want)), h)
                photo, mask = photo.resize(size, Image.LANCZOS), mask.resize(size, Image.BILINEAR)
                w = size[0]
                box = mask_box(np.asarray(mask) > 127, w, h)
        photos[i], masks[i], boxes[i] = photo, mask, box
    for it, photo, mask, b in zip(items, photos, masks, boxes):
        if it.get("view"):  # the object alone, for the colours and the outline check
            rgba = photo.copy()
            rgba.putalpha(mask)
            rgba = rgba.crop((b["x"], b["y"], b["x"] + b["w"], b["y"] + b["h"]))
            rgba.thumbnail((700, 700), Image.LANCZOS)
            rgba.save(it["view"])
    for it, photo, mask, f in zip(items, photos, masks, frame_views(boxes)):
        rgba = photo.copy()
        rgba.putalpha(mask)
        size = (max(1, round(photo.width * f["scale"])), max(1, round(photo.height * f["scale"])))
        scaled = rgba.resize(size, Image.LANCZOS)
        out = Image.new("RGB", (1024, 1024), (0, 0, 0))
        out.paste(scaled, (round(f["dx"]), round(f["dy"])), scaled)
        out.save(it["out"])
    return {"ok": True, "notes": notes, "real": real}


def comfy_json(path: str, body: dict | None = None, timeout: float = 30):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(COMFY + path, data=data, headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    return json.loads(raw) if raw else {}


def not_running(e: BaseException) -> bool:
    """ComfyUI's door is shut (it crashed or is off), not just slow to answer. Pure + tested."""
    return isinstance(e, ConnectionRefusedError) or isinstance(getattr(e, "reason", None), ConnectionRefusedError)


def node_file(history: dict, node: str) -> dict | None:
    """The first file a ComfyUI node saved (like nodeFiles). Pure + tested."""
    for key in ("images", "3d", "meshes", "files"):
        files = (((history or {}).get("outputs") or {}).get(node) or {}).get(key) or []
        if files and isinstance(files[0], dict) and files[0].get("filename"):
            return files[0]
    for v in (((history or {}).get("outputs") or {}).get(node) or {}).values():
        if isinstance(v, list) and v and isinstance(v[0], dict) and v[0].get("filename"):
            return v[0]
    return None


def comfy_error(history: dict) -> str:
    for m in ((history or {}).get("status") or {}).get("messages") or []:
        if isinstance(m, list) and len(m) > 1 and m[0] == "execution_error":
            return str((m[1] or {}).get("exception_message") or "the image engine stopped")[:300]
    return ""


def out_of_memory(error: str) -> bool:
    return bool(re.search(r"out of memory", error or "", re.I)) or ram_short(error)


def ram_short(error: str) -> bool:
    """The computer's own memory (RAM) ran out, not the card's (kit 1.9.58: "DefaultCPUAllocator: not enough memory")."""
    return bool(re.search(r"not enough memory|DefaultCPUAllocator|alloc_cpu", error or "", re.I))


def memory_words(error: str) -> str:
    """A memory error in plain words; any other error as it is. Pure + tested."""
    if ram_short(error):
        return "The Pocket 4 ran out of memory (RAM), even after clearing it and trying again. Close other programs on it, then try again."
    return "The card ran out of memory. Close other GPU apps on the laptop and try again." if out_of_memory(error) else error


def engine_stuck(error: str) -> bool:
    """ComfyUI lost its hold on the card's memory: every job fails until it's restarted (kit 1.9.57)."""
    return bool(re.search(r"VBAR allocation failed|Could not rese\w* Virtual Address|Fault failed: \d", error or "", re.I))


STUCK = "The graphics driver wouldn't give the image engine any memory, even after a restart. Restart the Pocket 4, then try again."
GONE = "The image engine stopped part-way. Try again in a few minutes."
GONE_S = 90       # ComfyUI has been off, or hasn't known the job, for this long: it stopped
MATCH_GOOD = 0.9  # this close to the photos: stop trying
MATCH_LOW = 0.55  # under this it doesn't look like the photos (measured: good prints 0.75 to 0.93, a wrong one 0.27)
LINE_MAX = 10     # prints waiting on this computer


def unlike_note(rep: dict) -> str:
    """The warning for a printable model that doesn't look like its photos, "" when it does. Pure + tested."""
    match = rep.get("match")
    if not rep.get("ok") or not isinstance(match, (int, float)) or match >= MATCH_LOW:
        return ""
    return (f"It can be printed, but it doesn't look much like your photo (only a {round(match * 100)}% match). Look at it closely "
            "first. A sharper photo, or more sides of it, usually fixes this.")


class CardLine:
    """Big jobs take the RTX 5080 one at a time, first come first served (kit 1.9.58; the owner, 2026-12-26: "If theres to much
    going on at once then use a queue system"). Prints and films share one line; a print's many steps never mix with another's."""

    class Ticket:
        pass

    def __init__(self, look_s: float = 1.5):
        self.cv, self.waiting, self.now, self.look_s = threading.Condition(), [], None, look_s

    def join(self) -> "CardLine.Ticket":
        t = self.Ticket()
        with self.cv:
            self.waiting.append(t)
        return t

    def leave(self, t) -> None:
        with self.cv:
            if t in self.waiting:
                self.waiting.remove(t)
            if self.now is t:
                self.now = None
            self.cv.notify_all()

    @contextlib.contextmanager
    def turn(self, t, stopped=lambda: False, say=lambda words: None):
        """Wait for this ticket's turn, then hold the card until the work is over. Raises InterruptedError when stopped."""
        try:
            while True:
                with self.cv:
                    if self.now is None and self.waiting[0] is t:
                        self.now = self.waiting.pop(0)
                        break
                    n = self.waiting.index(t) + (self.now is not None)
                say(f"Waiting in line: {n} job{'' if n == 1 else 's'} before it")
                if stopped():
                    raise InterruptedError("Stopped.")
                with self.cv:
                    if self.now is not None or self.waiting[0] is not t:
                        self.cv.wait(self.look_s)
            yield
        finally:
            self.leave(t)


def real_arg(sizes) -> list:
    return ["--real", ";".join(",".join(str(x) for x in r) for r in sizes)] if sizes else []


def try_score(rep: dict) -> float:
    """Printable first, then the one that looks most like the photos. Pure + tested."""
    return ((10.0 if rep.get("ok") else 0.0) - (2.0 if rep.get("wrong_shape") else 0.0)
            + float(rep.get("match") or 0.0) - 0.01 * len(rep.get("reasons") or []))


DEFAULT_PRINTER, DEFAULT_HEIGHT_MM = "h3c", 100.0


def print_settings(b: dict) -> tuple:
    """(printer, height mm) to make the file for. The owner, 24 Dec: "Do the minimum criteria by default so it never
    fails": an unknown or missing printer means the Bambu Lab H3C (0.4 mm nozzle), a missing height 100 mm, and a height
    outside 5-1000 mm is brought inside. Pure + tested."""
    printer = b.get("printer") if b.get("printer") in MIN_WALL_MM else DEFAULT_PRINTER
    try:
        height = float(b.get("height_mm") or DEFAULT_HEIGHT_MM)
    except (TypeError, ValueError):
        height = DEFAULT_HEIGHT_MM
    if height != height:  # NaN
        height = DEFAULT_HEIGHT_MM
    return printer, min(1000.0, max(5.0, height))


class PrintDesk:
    """Print Studio on this computer: one-time setup (downloads), and prints made one after the other."""
    fix_engine = None  # the drive server's (since, why): restarts ComfyUI, True when it's ready again
    room = None        # the drive server's (stage, empty): clears the memory for this step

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
        self.poll_s = 1.5  # how often a make looks at ComfyUI
        self.line = CardLine()   # the RTX 5080: prints and films, one at a time
        self.bench = CardLine()  # checks and colours: no card needed, so they never wait for a print or a film
        # Request id (the Intel's queue job id) -> the print it started, so a hand-over sent again after its answer was
        # lost gets the same print instead of a second one (Forge #46). Kept on disk across restarts.
        self.requests_file = os.path.join(root, "logs", "print-requests.json")
        try:
            with open(self.requests_file, encoding="utf-8") as f:
                self.requests: dict[str, str] = {str(k): str(v) for k, v in json.load(f).items()}
        except (OSError, ValueError, AttributeError):
            self.requests = {}

    def _save_requests(self) -> None:
        """Write the receipts to disk; raises OSError when it can't (call with the lock held)."""
        os.makedirs(os.path.dirname(self.requests_file), exist_ok=True)
        tmp = self.requests_file + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(self.requests, f)
        os.replace(tmp, self.requests_file)

    def _remember(self, request: str, jid: str) -> None:
        """Note which print a request started (call with the lock held). Raises OSError if the note can't be kept:
        the caller then refuses the job, so a later resend can't start a second one (Forge #54)."""
        before = dict(self.requests)
        self.requests[request] = jid
        self.requests = dict(list(self.requests.items())[-REQUESTS_KEPT:])
        try:
            self._save_requests()
        except OSError:
            self.requests = before
            raise

    def _forget(self, request: str) -> None:
        """Drop a receipt whose work never started or no longer exists (call with the lock held)."""
        if self.requests.pop(request, None) is not None:
            try:
                self._save_requests()
            except OSError as e:
                self.log(f"Print desk: couldn't save the request list ({e})")

    def _receipt(self, request: str) -> dict | None:
        """The answer for a request already taken, or None to take it as new. A receipt only counts while its work is
        running here or its result is on disk; one left by a restart mid-make is dropped so the job can run again."""
        jid = self.requests.get(request)
        if not jid:
            return None
        if jid in self.jobs:
            return {"id": jid, "state": self.jobs[jid]["state"], "repeat": True}
        if os.path.isfile(os.path.join(self.out, jid, "report.json")):
            return {"id": jid, "state": "done", "repeat": True}
        self.log(f"Print desk: request {request} had started {jid}, which isn't running or finished here; taking it again")
        self._forget(request)
        return None

    # one-time setup
    def missing(self) -> list[tuple]:
        out = []
        for m in MODELS + EDIT_MODELS:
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
        miss = self.missing() if has else MODELS + EDIT_MODELS
        try:
            free = shutil.disk_usage(self.root).free
        except OSError:
            free = 0
        return {"comfy": has, "tools": self.tools_ready(), "models": not any(m in MODELS for m in miss),
                "edit": not any(m in EDIT_MODELS for m in miss),
                "missing_gb": round(sum(m[3] for m in miss) / 1e9, 1), "free_gb": round(free / 1e9, 1),
                "setting_up": self.setting_up, "style": True, "real": True, **({"progress": self.progress} if self.progress else {})}

    def busy(self) -> bool:
        return self.setting_up or any(j.get("state") == "running" for j in list(self.jobs.values()))

    def unfinished(self) -> bool:
        """Was a model download cut off? Its .part file is there, or some of the big Pixal3D files are and others not."""
        if not os.path.exists(self.python):
            return False
        miss = {m[1] for m in self.missing()}
        if not miss:
            return False
        started = any(os.path.exists(os.path.join(self.comfy, "models", m[0], m[1] + ".part")) for m in MODELS + EDIT_MODELS)
        core = [m[1] for m in MODELS]
        return started or (any(n in miss for n in core) and any(n.startswith("pixal3d") and n not in miss for n in core))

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
    def start_style(self, b: dict) -> tuple[int, dict]:
        """Colour, texture and base on a model that already passed (`from` is its job)."""
        old = str(b.get("from") or "")
        done = self.job(old) or {}
        rep = done.get("report") or {}
        if not rep.get("ok") or rep.get("styled") or not os.path.isfile(os.path.join(self.out, old, "preview.stl")):
            return 404, {"error": "That model isn't on this computer any more. Make it again."}
        s = read_style(b)
        if isinstance(s, str):
            return 400, {"error": s}
        if not os.path.exists(self.python):
            return 503, {"error": "Print Studio needs the computer with ComfyUI (beast mode)."}
        with self.lock:
            if len(self.bench.waiting) >= LINE_MAX:
                return 409, {"error": "Too many models are waiting already. Try again in a few minutes."}
            jid = time.strftime("%Y%m%d-%H%M%S-") + os.urandom(3).hex()
            self.jobs[jid] = {"state": "running", "step": "Building it with your colours, texture and base"}
            t = self.bench.join()
        threading.Thread(target=self._in_turn, args=(self.bench, t, jid, lambda: False, "Building it with your colours, texture and base",
                                                     self._style, jid, old, b, str(rep.get("printer") or "fdm")), daemon=True).start()
        return 200, {"id": jid, "state": "running"}

    def _style(self, jid: str, old: str, b: dict, printer: str) -> None:
        out = os.path.join(self.out, jid)
        try:
            os.makedirs(out, exist_ok=True)
            if not self.tools_ready():
                self.install_tools()
                self.progress = {}
            path = os.path.join(out, "style.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump(b, f)
            self._run(["--style", path, "--src", os.path.join(self.out, old), "--out", out, "--printer", printer], JOB_TIMEOUT_S)
            with open(os.path.join(out, "report.json"), encoding="utf-8") as f:
                self.jobs[jid] = {"state": "done", "report": json.load(f)}
        except Exception as e:  # noqa: BLE001
            self.log(f"Print styling failed: {e}")
            self.jobs[jid] = {"state": "done", "report": {
                "ok": False, "status": "blocked", "reasons": [f"It stopped: {str(e)[:200]}"], "notes": []}}

    def start(self, b: dict, stopped=lambda: False) -> tuple[int, dict]:
        request = str(b.get("request") or "")
        request = request if REQUEST_ID.fullmatch(request) else ""
        if request:
            with self.lock:
                seen = self._receipt(request)
            if seen:  # the same job again: its answer was lost on the way back (Forge #46)
                return 200, seen
        if isinstance(b.get("style"), dict):
            return self.start_style(b["style"])
        if isinstance(b.get("make"), dict):
            return self.start_make(b["make"], stopped, request)
        if isinstance(b.get("shapes"), list) and isinstance(b.get("cutout"), dict):
            # A make plan sent without its "make" wrapper (the Intel's job inbox before kit 1.9.35).
            return self.start_make(b, stopped, request)
        if not b.get("url") and not isinstance(b.get("comfy"), dict):
            # Owner, 24 Dec: "printer must be..." showed for a request that arrived with nothing in it.
            return 400, {"error": "The request reached this computer empty, so there was nothing to make. "
                                  "Reload the page (Ctrl+F5) and press it again."}
        printer, height = print_settings(b)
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
            if len(self.bench.waiting) >= LINE_MAX:
                return 409, {"error": "Too many models are waiting already. Try again in a few minutes."}
            jid = time.strftime("%Y%m%d-%H%M%S-") + os.urandom(3).hex()
            self.jobs[jid] = {"state": "running", "step": "Starting"}
            t = self.bench.join()
        threading.Thread(target=self._in_turn, args=(self.bench, t, jid, stopped, "Starting",
                                                     self._check, jid, url, src, height, printer, read_sizes(b.get("real"))), daemon=True).start()
        return 200, {"id": jid, "state": "running"}

    def start_make(self, m: dict, stopped=lambda: False, request: str = "") -> tuple[int, dict]:
        """The whole model on this computer: cut-out, shape tries, check. `m`: photos [{id, file, cut, label}],
        cutout (graph), shapes ([[full, medium], ...] one pair per try), height_mm, printer."""
        printer, height = print_settings(m)
        if isinstance(m.get("drawn"), dict):                 # kit 1.9.52: a queued job carries both plans
            m = {**m["drawn"], "car": m.get("car")} if self.status()["edit"] else {**m, "undrawn": True}
        m = {**m, "printer": printer, "height_mm": height}
        photos = m.get("photos") if isinstance(m.get("photos"), list) else []
        shapes = m.get("shapes") if isinstance(m.get("shapes"), list) else []
        if not 1 <= len(photos) <= 5 or not 1 <= len(shapes) <= 5 or not isinstance(m.get("cutout"), dict):
            return 400, {"error": "send 1 to 5 photos, the cut-out and 1 to 5 tries"}
        for p in photos:
            if not isinstance(p, dict) or not MAKE_NAME.match(os.path.basename(str(p.get("file", "")))) \
                    or not MAKE_NAME.match(str(p.get("cut", ""))) or not str(p.get("cut", "")).endswith("-cut.png"):
                return 400, {"error": "unexpected photo names"}
        draw = m.get("draw") if isinstance(m.get("draw"), list) else []
        if len(draw) > 4 or not all(isinstance(d, dict) and MAKE_NAME.match(str(d.get("file", ""))) and isinstance(d.get("graphs"), list)
                                    and d["graphs"] and all(isinstance(g, dict) for g in d["graphs"]) for d in draw):
            return 400, {"error": "unexpected drawing steps"}
        if not all(isinstance(t, list) and 1 <= len(t) <= 2 and all(isinstance(g, dict) for g in t) for t in shapes):
            return 400, {"error": "each try is one or two graphs"}
        if not os.path.exists(self.python):
            return 503, {"error": "Print Studio needs the computer with ComfyUI (beast mode)."}
        with self.lock:
            seen = self._receipt(request) if request else None
            if seen:  # sent twice at once
                return 200, seen
            if len(self.line.waiting) >= LINE_MAX:
                return 409, {"error": f"{LINE_MAX} jobs are waiting already. Try again when one is finished."}
            jid = time.strftime("%Y%m%d-%H%M%S-") + os.urandom(3).hex()
            self.jobs[jid] = {"state": "running", "step": "Starting on the Pocket 4"}
            t = self.line.join()  # in the order they were asked for
            try:
                if request:
                    self._remember(request, jid)
                self._start_worker(threading.Thread(target=self._in_turn, args=(
                    self.line, t, jid, stopped, "Starting on the Pocket 4", self._make, jid, m, photos, shapes, height, printer, stopped), daemon=True))
            except (OSError, RuntimeError) as e:
                # Fail closed (Forge #54): no receipt without work and no work without a receipt. The Intel tries again.
                self.jobs.pop(jid, None)
                self.line.leave(t)
                if request:
                    self._forget(request)
                self.log(f"Print desk: couldn't start the job ({e})")
                return 503, {"error": "This computer couldn't start the job just now. It will be sent again."}
        return 200, {"id": jid, "state": "running"}

    def _start_worker(self, t: threading.Thread) -> None:
        t.start()

    def _in_turn(self, line: CardLine, ticket, jid: str, stopped, step: str, work, *args) -> None:
        """Wait in line, then do the work. The job says how many are before it, and can be stopped while it waits."""
        def say(words: str) -> None:
            self.jobs[jid]["step"] = words
        try:
            with line.turn(ticket, stopped, say):
                say(step)
                work(*args)
        except InterruptedError as e:
            self.jobs[jid] = {"state": "done", "report": {"ok": False, "status": "stopped", "reasons": [str(e)], "notes": []}}

    def _room(self, stage: str, empty: bool = False) -> None:
        """Clear the memory for this step. The step still runs when that fails."""
        try:
            if self.room:
                self.room(stage, empty)
        except Exception as e:  # noqa: BLE001
            self.log(f"Print 3D: couldn't clear the memory first ({type(e).__name__})")

    def _comfy_run(self, jid: str, graph: dict, label: str, stopped, stage: str = "shape") -> dict:
        """One ComfyUI job, kept going through what can be fixed: out of memory = everything unloaded and the same step run
        again, then ComfyUI restarted (kit 1.9.58); a stuck engine = restarted (kit 1.9.57: "VBAR allocation failed")."""
        emptied, fixes = False, 0
        self._room(stage)
        while True:
            made = self._comfy_go(jid, graph, label, stopped)
            err = made["error"]
            if stopped():
                raise InterruptedError("Stopped.")
            if out_of_memory(err) and not emptied:
                emptied = True
                self.jobs[jid]["step"] = "Making room in the memory, then carrying on"
                self.log(f"Print 3D: out of memory, clearing it and running the step again: {err[:160]}")
                self._room(stage, True)
                continue
            why = "stuck" if engine_stuck(err) else "memory" if ram_short(err) or err == GONE else ""
            if not why or not self.fix_engine or fixes >= (2 if why == "stuck" else 1):
                break
            fixes += 1
            self.jobs[jid]["step"] = "Restarting the image engine, then carrying on"
            self.log(f"Print 3D: restarting the image engine ({why})")
            if not self.fix_engine(time.time(), why):
                break
            if stopped():
                raise InterruptedError("Stopped.")
            self._room(stage)
        if out_of_memory(err):
            self._room(stage, True)  # a clean start for the smaller try
        return {**made, "error": STUCK} if engine_stuck(err) else made

    def _comfy_go(self, jid: str, graph: dict, label: str, stopped) -> dict:
        try:
            pid = comfy_json("/prompt", {"prompt": graph, "client_id": "og-print-make"})["prompt_id"]
        except OSError as e:
            if not_running(e):  # the caller restarts it
                return {"history": {}, "error": GONE}
            raise
        t0, seen = time.time(), time.time()
        while True:
            time.sleep(self.poll_s)
            if stopped():
                try:
                    comfy_json("/queue", {"delete": [pid]})
                    comfy_json("/interrupt", {})
                except Exception:  # noqa: BLE001
                    pass
                raise InterruptedError("Stopped.")
            self.jobs[jid]["step"] = f"{label} · {int(time.time() - t0)} s"
            try:
                h = (comfy_json(f"/history/{pid}") or {}).get(pid)
            except Exception:  # noqa: BLE001 — ComfyUI busy or restarting: keep waiting
                h = None
            if h and (h.get("status") or {}).get("completed") is not None or (h and h.get("outputs")):
                return {"history": h, "error": comfy_error(h)}
            try:
                q = comfy_json("/queue")
                if any(r[1] == pid for k in ("queue_running", "queue_pending") for r in q.get(k) or []):
                    seen = time.time()
            except Exception as e:  # noqa: BLE001
                if not not_running(e):
                    seen = time.time()  # too busy to answer is still working: never restart that
            if time.time() - seen > GONE_S:  # it crashed or was restarted, and forgot this job
                return {"history": {}, "error": GONE}
            if time.time() - t0 > 40 * 60:
                raise TimeoutError("The image engine took over 40 minutes. Try again.")

    def _comfy_path(self, f: dict) -> str | None:
        folder = {"output": "output", "temp": "temp", "input": "input"}.get(str(f.get("type") or "output"))
        return inside(os.path.join(self.comfy, folder), str(f.get("subfolder") or ""), str(f.get("filename") or "")) if folder else None

    def draw_only(self, draw: list, stopped) -> list[str]:
        """Just the photo editor's pictures, no model (kit 1.9.53). Answers their paths. Raises when it can't."""
        if not self.status()["edit"]:
            raise RuntimeError("The photo editor's models aren't on this computer.")
        jid = "draw-" + os.urandom(3).hex()
        with self.lock:
            if self.busy():
                raise BlockingIOError("Another model is being made or checked.")
            self.jobs[jid] = {"state": "running", "step": "Starting"}
            t = self.line.join()
        halt = lambda: stopped(self.jobs[jid]["step"])  # noqa: E731
        try:
            with self.line.turn(t, halt, lambda words: self.jobs[jid].update(step=words)):
                for i, d in enumerate(draw, 1):
                    self._draw(jid, d, 0, f"Drawing {d['label']} ({i} of {len(draw)})", halt)
        finally:
            self.jobs.pop(jid, None)
        return [os.path.join(self.comfy, "input", d["file"]) for d in draw]

    def _draw(self, jid: str, d: dict, go: int, label: str, stopped) -> None:
        """One side nobody photographed, drawn by the photo editor and put where the next steps read it."""
        made = self._comfy_run(jid, d["graphs"][min(go, len(d["graphs"]) - 1)], label, stopped, "draw")
        if made["error"]:
            raise RuntimeError(memory_words(made["error"]))
        f = node_file(made["history"], "save")
        path = f and self._comfy_path(f)
        if not path or not os.path.isfile(path):
            raise RuntimeError("A drawn side didn't come back from ComfyUI. Try again.")
        shutil.copy2(path, os.path.join(self.comfy, "input", str(d["file"])))

    def _cut(self, jid: str, m: dict, photos: list, sizes: list, out: str, last: bool, stopped) -> dict:
        """Cut the object out of every photo and drawn side, framed for the shape model."""
        cut = self._comfy_run(jid, m["cutout"], "Finding the object in your photos", stopped)
        if cut["error"]:
            raise RuntimeError(memory_words(cut["error"]))
        items = []
        for i, p in enumerate(photos):
            f = node_file(cut["history"], f"mask{i}")
            mask = f and self._comfy_path(f)
            photo = inside(os.path.join(self.comfy, "input"), str(p["file"]))
            if not mask or not photo or not os.path.isfile(mask) or not os.path.isfile(photo):
                raise RuntimeError("The cut-out didn't come back from ComfyUI. Try again.")
            side = str(p.get("id") or "")
            it = {"photo": photo, "mask": mask, "label": str(p.get("label") or side), "last": last,
                  "out": os.path.join(self.comfy, "input", str(p["cut"]))}
            if side in SIDES:
                it["view"] = os.path.join(out, f"view-{side}.png")
            it.update(side=side, drawn=bool(p.get("drawn")), mirror=bool(p.get("mirror")), sizes=sizes)
            items.append(it)
        self.jobs[jid]["step"] = "Cutting out the object"
        spec = os.path.join(out, "cut.json")
        with open(spec, "w", encoding="utf-8") as fh:
            json.dump(items, fh)
        r = self._run(["--cut", spec], 300)
        text = (r.stdout or "").strip()
        got = json.loads(text.splitlines()[-1]) if text else {}
        return got if got.get("ok") or got.get("error") else {"error": "The cut-out step stopped: " + (r.stderr or "")[-200:]}

    def _make(self, jid: str, m: dict, photos: list, shapes: list, height: float, printer: str, stopped) -> None:
        job, out = self.jobs[jid], os.path.join(self.out, jid)
        notes: list[str] = []
        try:
            os.makedirs(out, exist_ok=True)
            sizes = read_sizes(m.get("real"))
            draw = m.get("draw") if isinstance(m.get("draw"), list) else []
            posed = bool(draw) or len(photos) > 1
            for go in range(2 if draw else 1):
                for i, d in enumerate(draw, 1):
                    self._draw(jid, d, go, f"Drawing the {str(d.get('label') or 'other').lower()} view ({i} of {len(draw)})", stopped)
                got = self._cut(jid, m, photos, sizes if posed else [], out, go == 1, stopped)
                if not got.get("redraw"):
                    break
            if not got.get("ok"):
                raise RuntimeError(got.get("error") or "The cut-out step stopped.")
            if got.get("real"):
                sizes = [got["real"]]  # settled from the sides and the AI's answers together
            if m.get("undrawn"):
                notes.append("Made from your photos alone: the photo editor that draws the missing sides isn't on this computer yet.")
            if draw:
                notes.append("The sides you didn't photograph were drawn by AI from your photo, so small details there are a guess.")
            notes += got.get("notes") or []
            best, best_score = None, -1.0
            for n, pair in enumerate(shapes, 1):
                label = f"Try {n} of {len(shapes)} · " if len(shapes) > 1 else ""
                made = self._comfy_run(jid, pair[0], f"{label}Building the shape", stopped)
                if made["error"] and out_of_memory(made["error"]) and len(pair) > 1:
                    notes.append("It ran out of memory at full detail, so this was made at medium detail.")
                    made = self._comfy_run(jid, pair[1], f"{label}Building the shape at medium detail", stopped)
                if made["error"]:
                    if n == len(shapes) and best is None:
                        raise RuntimeError(memory_words(made["error"]))
                    continue
                f = node_file(made["history"], "save")
                glb = f and self._comfy_path(f)
                if not glb or not os.path.isfile(glb):
                    continue
                job["step"] = f"{label}Checking and repairing"
                tdir = os.path.join(out, f"try{n}")
                os.makedirs(tdir, exist_ok=True)
                self._run(["--src", glb, "--out", tdir, "--height-mm", str(height), "--printer", printer, "--views", out,
                           *real_arg(sizes), *(["--posed"] if posed else []), *(["--car"] if m.get("car") is True else [])], JOB_TIMEOUT_S)
                with open(os.path.join(tdir, "report.json"), encoding="utf-8") as fh:
                    rep = json.load(fh)
                score = try_score(rep)
                if score > best_score:
                    best, best_score = (tdir, rep), score
                if rep.get("ok") and rep.get("match", 1) >= MATCH_GOOD and not rep.get("wrong_shape"):
                    break  # printable and it looks like the photos: no need for more tries
            if best is None:
                raise RuntimeError("ComfyUI finished without a model. Try again.")
            for name in os.listdir(best[0]):
                shutil.copy2(os.path.join(best[0], name), os.path.join(out, name))
            rep = best[1]
            warn = unlike_note(rep)
            if warn:
                rep["unlike"] = True  # still theirs to look at and download, but never called ready
                notes.insert(0, warn)
            rep["notes"] = notes + list(rep.get("notes") or [])
            with open(os.path.join(out, "report.json"), "w", encoding="utf-8") as fh:
                json.dump(rep, fh, indent=1)
            self.jobs[jid] = {"state": "done", "report": rep}
        except Exception as e:  # noqa: BLE001
            stop = isinstance(e, InterruptedError)
            if not stop:
                self.log(f"Print 3D make failed: {e}")
            self.jobs[jid] = {"state": "done", "report": {"ok": False, "status": "stopped" if stop else "blocked",
                                                          "reasons": [str(e)[:300]], "notes": notes}}

    def _check(self, jid: str, url: str, src: str | None, height: float, printer: str, sizes: list = ()) -> None:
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
            self._run(["--src", src or "", "--out", out, "--height-mm", str(height), "--printer", printer,
                       *real_arg(sizes)], JOB_TIMEOUT_S)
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
    ap.add_argument("--cut", help="a JSON list of {photo, mask, out, label}: cut the object out of each photo")
    ap.add_argument("--src")
    ap.add_argument("--style", help="a style file; --src is then the folder of the checked model")
    ap.add_argument("--out")
    ap.add_argument("--height-mm", type=float, default=100)
    ap.add_argument("--printer", default="fdm", choices=sorted(MIN_WALL_MM))
    ap.add_argument("--up", default="y", choices=["y", "z"])
    ap.add_argument("--max-faces", type=int, default=900_000)
    ap.add_argument("--real", default="", help="the real object's width,length,height; several answers split by ;")
    ap.add_argument("--posed", action="store_true", help="its front is known to face -y")
    ap.add_argument("--views", default="", help="folder with view-<side>.png cut-outs to compare with")
    ap.add_argument("--car", action="store_true", help="it's a car: it must be car shaped and stand on four wheels")
    a = ap.parse_args(argv)
    if a.setup:
        return setup()
    if a.cut:
        try:
            with open(a.cut, encoding="utf-8") as fh:
                got = cut_photos(json.load(fh))
        except Exception as e:  # noqa: BLE001
            got = {"ok": False, "error": f"The cut-out step stopped: {str(e)[:200]}"}
        print(json.dumps(got))
        return 0 if got.get("ok") else 2
    if not a.src or not a.out:
        ap.error("--src and --out are needed")
    if not 5 <= a.height_mm <= 1000:
        ap.error("--height-mm must be 5 to 1000")
    try:
        if a.style:
            with open(a.style, encoding="utf-8") as fh:
                rep = apply_style(a.src, json.load(fh), a.out, a.printer)
        else:
            rep = prepare(a.src, a.out, a.height_mm, a.printer, a.up, a.max_faces,
                          [x.split(",") for x in a.real.split(";")] if a.real else None, a.posed, a.views, a.car)
    except Exception as e:  # noqa: BLE001
        rep = {"ok": False, "status": "blocked", "reasons": [f"The print check stopped: {e}"], "notes": []}
    os.makedirs(a.out, exist_ok=True)
    with open(os.path.join(a.out, "report.json"), "w", encoding="utf-8") as fh:
        json.dump(rep, fh, indent=1)
    print(json.dumps(rep))
    return 0 if rep.get("ok") else 2


if __name__ == "__main__":
    sys.exit(main())
