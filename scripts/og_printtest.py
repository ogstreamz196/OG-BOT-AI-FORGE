"""OG BOT print test (kit 1.9.49; the owner, 2026-12-25: "Test it and see if upgrades are needed or if meshi needs to step in").

Once, while the RTX 5080 is docked and nobody is using it, this makes five PRINTME3D products from the shop's own example
pictures (never a customer's photo) with the same Pixal3D recipe the studio uses, checks them with og_print.py, and puts
the results (numbers and one small picture each) in the machine's health report. It never touches customer orders, sends
nothing anywhere else, waits for every other job, and stops when the Forge is turned off.

Raise TEST_ID to run it again. logs/print-test.json holds the results; og-drive.json "print_test": false turns it off.
"""
from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import time

TEST_ID = "2026-12-25a"
SITE = "https://print.ogbot.co.uk/img/"
ITEMS = [  # (name, picture, standing height in mm). Heights give roughly the shop's starting sizes.
    ("corgi", "example-photo.webp", 100),
    ("car", "car-shot.webp", 45),
    ("person", "person-shot.webp", 120),
    ("family", "family-shot.webp", 150),
    ("keyring", "keyring-shot.webp", 50),
]
SEEDS = (11, 23)              # two tries each, like the studio; the desk keeps the better one
MOST_GOES = 2                 # a restart or an error in the middle: one more go, never a loop
QUIET_S = 10 * 60             # nobody used the AI for this long
SHOW_PICTURES_S = 6 * 3600    # small pictures ride along this long after the last result, then only the numbers
KEEP = ("ok", "size_mm", "volume_cm3", "thin_share", "thinnest_mm", "thickened", "joined", "loose_parts", "repaired",
        "rebuilt", "supports", "match", "faces_in", "seconds", "reasons", "notes")

# The studio's own recipe (src/lib/print3d.ts, one front photo, full detail). src/test/print-test-recipe.test.ts fails when
# the studio's changes and this doesn't.
RECIPE = json.loads(r"""
{
 "cutout": {
  "bg": {"class_type": "LoadBackgroundRemovalModel", "inputs": {"bg_removal_name": "birefnet.safetensors"}},
  "load0": {"class_type": "LoadImage", "inputs": {"image": "PHOTO"}},
  "cut0": {"class_type": "RemoveBackground", "inputs": {"bg_removal_model": ["bg", 0], "image": ["load0", 0], "resolution": 1024}},
  "toimg0": {"class_type": "MaskToImage", "inputs": {"mask": ["cut0", 0]}},
  "mask0": {"class_type": "PreviewImage", "inputs": {"images": ["toimg0", 0]}}
 },
 "shape": {
  "front": {"class_type": "LoadImage", "inputs": {"image": "CUT"}},
  "vision": {"class_type": "CLIPVisionLoader", "inputs": {"clip_name": "dino_v3_L_naf_fp32.safetensors"}},
  "moge": {"class_type": "LoadMoGeModel", "inputs": {"model_name": "moge_2_vitl_normal_fp16.safetensors"}},
  "depth": {"class_type": "MoGeInference", "inputs": {"moge_model": ["moge", 0], "image": ["front", 0], "resolution_level": 9, "fov_x_degrees": 0, "batch_size": 4, "force_projection": true, "apply_mask": true, "refine_steps": 3}},
  "fov": {"class_type": "MoGeGeometryToFOV", "inputs": {"moge_geometry": ["depth", 0], "axis": "horizontal", "unit": "degrees"}},
  "look": {"class_type": "Pixal3DConditioning", "inputs": {"clip_vision_model": ["vision", 0], "image": ["front", 0], "camera_angle_x": ["fov", 0]}},
  "model": {"class_type": "UNETLoader", "inputs": {"unet_name": "pixal3d_int8_convrot.safetensors", "weight_dtype": "default"}},
  "vae": {"class_type": "VAELoader", "inputs": {"vae_name": "trellis_2_shape_vae_bf16.safetensors"}},
  "cfgA": {"class_type": "CFGOverride", "inputs": {"model": ["model", 0], "cfg": 1, "start_percent": 0.667, "end_percent": 1}},
  "rescaleA": {"class_type": "RescaleCFG", "inputs": {"model": ["cfgA", 0], "multiplier": 0.7}},
  "shiftA": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["rescaleA", 0], "shift": 5}},
  "cfgB": {"class_type": "CFGOverride", "inputs": {"model": ["model", 0], "cfg": 1, "start_percent": 0.769, "end_percent": 1}},
  "modelB": {"class_type": "RescaleCFG", "inputs": {"model": ["cfgB", 0], "multiplier": 0.5}},
  "empty": {"class_type": "EmptyTrellis2LatentStructure", "inputs": {"batch_size": 1}},
  "rough": {"class_type": "KSampler", "inputs": {"model": ["shiftA", 0], "positive": ["look", 0], "negative": ["look", 1], "latent_image": ["empty", 0], "seed": 0, "steps": 12, "cfg": 7.5, "sampler_name": "euler", "scheduler": "normal", "denoise": 1}},
  "voxel": {"class_type": "VaeDecodeStructureTrellis2", "inputs": {"samples": ["rough", 0], "vae": ["vae", 0], "resolution": "32"}},
  "stage": {"class_type": "Trellis2ShapeStage", "inputs": {"positive": ["look", 0], "negative": ["look", 1], "voxel": ["voxel", 0]}},
  "shape": {"class_type": "KSampler", "inputs": {"model": ["modelB", 0], "positive": ["stage", 0], "negative": ["stage", 1], "latent_image": ["stage", 2], "seed": 0, "steps": 20, "cfg": 7.5, "sampler_name": "euler", "scheduler": "normal", "denoise": 1}},
  "up": {"class_type": "Trellis2UpsampleStage", "inputs": {"positive": ["stage", 0], "negative": ["stage", 1], "shape_latent": ["shape", 0], "vae": ["vae", 0], "target_resolution": 1536}},
  "fine": {"class_type": "KSampler", "inputs": {"model": ["modelB", 0], "positive": ["up", 0], "negative": ["up", 1], "latent_image": ["up", 2], "seed": 0, "steps": 12, "cfg": 7.5, "sampler_name": "euler", "scheduler": "simple", "denoise": 1}},
  "mesh": {"class_type": "VaeDecodeShapeTrellis", "inputs": {"samples": ["fine", 0], "vae": ["vae", 0]}},
  "solid": {"class_type": "RemeshMesh", "inputs": {"mesh": ["mesh", 0], "resolution": 768, "sign_mode": "solid", "sign_mode.fill": 20, "sign_mode.qef": false, "band": 1, "project_back": 1, "fix_poles": false, "smooth_iters": 0, "drop_small_components": 0.01, "precluster_max_verts": 20000000}},
  "save": {"class_type": "SaveGLB", "inputs": {"mesh": ["solid", 0], "filename_prefix": "3d/og-print"}}
 }
}
""")


def plan(stamp: str, height_mm: float, printer: str = "h3c", seeds=SEEDS, car: bool = False) -> dict:
    """What PrintDesk.start_make wants, for one front photo saved as og-print-<stamp>-front.png. Pure + tested."""
    photo, cut = f"og-print-{stamp}-front.png", f"og-print-{stamp}-front-cut.png"

    def graph(name: str, seed: int = 0, detail: int = 1536) -> dict:
        g = json.loads(json.dumps(RECIPE[name]))
        for node in g.values():
            i = node["inputs"]
            if i.get("image") in ("PHOTO", "CUT"):
                i["image"] = photo if i["image"] == "PHOTO" else cut
            if "seed" in i:
                i["seed"] = seed
        if name == "shape" and detail != 1536:               # the retry when the card runs out of memory
            g["up"]["inputs"]["target_resolution"], g["solid"]["inputs"]["resolution"] = detail, 512
        return g

    return {"photos": [{"id": "front", "file": photo, "cut": cut, "label": "Front"}], "cutout": graph("cutout"),
            "shapes": [[graph("shape", s), graph("shape", s, 1024)] for s in seeds], "height_mm": height_mm, "printer": printer, **({"car": True} if car else {})}


def next_item(done: dict) -> tuple | None:
    """The first product without a result that hasn't used up its goes. Pure + tested."""
    for it in ITEMS:
        r = done.get(it[0]) or {}
        if "ok" not in r and r.get("goes", 0) < MOST_GOES:
            return it
    return None


class PrintTest:
    """`gate()` says "go" or what it waits for; `ready()` hands the card over; `stopped()` is the Forge's OFF switch."""

    def __init__(self, here: str, desk, fetch, gate, ready, stopped, log=print):
        self.path = os.path.join(here, "logs", "print-test.json")
        self.here, self.desk, self.fetch, self.gate, self.ready, self.stopped, self.log = here, desk, fetch, gate, ready, stopped, log
        self.note = "waiting"
        try:
            with open(self.path, encoding="utf-8") as f:
                self.data = json.load(f)
        except (OSError, ValueError):
            self.data = {}
        if self.data.get("id") != TEST_ID:
            self.data = {"id": TEST_ID, "items": {}}

    def save(self) -> None:
        os.makedirs(os.path.dirname(self.path), exist_ok=True)
        with open(self.path + ".new", "w", encoding="utf-8") as f:
            json.dump(self.data, f)
        os.replace(self.path + ".new", self.path)

    def finished(self) -> bool:
        return next_item(self.data["items"]) is None

    def status(self) -> dict:
        """For the heartbeat. Pictures only while they're fresh, so the machine's record stays small."""
        fresh = time.time() - float(self.data.get("at") or 0) < SHOW_PICTURES_S
        items = {k: {a: b for a, b in v.items() if a != "picture" or fresh} for k, v in self.data["items"].items()}
        return {"id": TEST_ID, "note": "done" if self.finished() else self.note, "items": items}

    def step(self) -> bool:
        """Make the next product if the card is free. True when one was tried."""
        it = next_item(self.data["items"])
        if it is None:
            return False
        self.note = self.gate()
        if self.note != "go":
            return False
        desk = self.desk()
        if desk is None or desk.busy():
            self.note = "waiting for Print 3D"
            return False
        gone = [m[1] for m in desk.missing() if "flux" not in m[1] and "qwen" not in m[1]]
        if gone or not desk.tools_ready():                    # downloads stay the owner's choice (Print 3D -> Set up)
            self.note = "Print 3D isn't set up here: " + (", ".join(gone) or "the mesh tools")
            return False
        name, picture, height = it
        rec = self.data["items"].setdefault(name, {})
        rec["goes"] = rec.get("goes", 0) + 1
        self.save()
        self.note = f"making the {name}"
        t0 = time.time()
        try:
            stamp = "test" + name.replace("-", "")[:8]
            data = self.fetch(SITE + picture)
            with open(os.path.join(desk.comfy, "input", f"og-print-{stamp}-front.png"), "wb") as f:
                f.write(data)                                 # ComfyUI reads the picture by what's in it, not its name
            self.ready()
            code, got = desk.start_make(plan(stamp, height, car=name == "car"), self.stopped)
            if code != 200:
                raise RuntimeError(got.get("error") or f"answer {code}")
            jid = got["id"]
            while (desk.job(jid) or {}).get("state") == "running":
                time.sleep(3)
            rep = (desk.job(jid) or {}).get("report") or {}
            if rep.get("status") == "stopped":
                rec["goes"] -= 1                              # the owner turned the Forge off: not the test's fault
                self.save()
                return True
            rec.update({k: rep[k] for k in KEEP if k in rep}, ok=bool(rep.get("ok")), took_s=round(time.time() - t0))
            stl = os.path.join(desk.out, jid, "model.stl")
            if os.path.isfile(stl):
                r = subprocess.run([desk.python, "-s", os.path.join(self.here, "og_printtest.py"), stl], capture_output=True,
                                   timeout=180, creationflags=0x08000000 if os.name == "nt" else 0)
                if r.returncode == 0 and len(r.stdout) < 60_000:
                    rec["picture"] = r.stdout.decode("ascii").strip()
        except Exception as e:  # noqa: BLE001
            rec["error"] = str(e)[:200]
        self.data["at"] = int(time.time())
        self.save()
        self.log(f"Print test: {name} {'passed' if rec.get('ok') else 'did not pass'} in {time.time() - t0:.0f} s")
        return True


def picture(stl: str, size: int = 200) -> bytes:
    """Three small grey views side by side as a JPEG: front corner, side, back corner."""
    import io
    import numpy as np
    import trimesh
    from PIL import Image
    m = trimesh.load(stl, force="mesh")
    pts, face = trimesh.sample.sample_surface(m, 3_000_000, seed=1)   # enough that no dot of the far side shows through
    pts, n = pts - (m.bounds[0] + m.bounds[1]) / 2, m.face_normals[face]
    sheet = np.full((size, size * 3), 255.0)
    k = size * 0.48 / float(np.linalg.norm(pts, axis=1).max())
    for i, yaw in enumerate((0.6, 1.571, 3.74)):
        c, s, cp, sp = np.cos(yaw), np.sin(yaw), np.cos(0.2), np.sin(0.2)
        turn = np.array([[c, -s, 0], [s * sp, c * sp, cp], [s * cp, c * cp, -sp]])   # right, up, away
        p, q = pts @ turn.T, n @ turn.T
        x = np.clip(p[:, 0] * k + size / 2, 0, size - 1).astype(int) + i * size
        y = np.clip(size / 2 - p[:, 1] * k, 0, size - 1).astype(int)
        far = np.argsort(-p[:, 2])
        sheet[y[far], x[far]] = 50 + 190 * np.clip(-0.7 * q[far, 2] + 0.35 * q[far, 1], 0, 1)
    out = io.BytesIO()
    Image.fromarray(sheet.astype("uint8")).save(out, "JPEG", quality=70)
    return out.getvalue()


def small(path: str, limit: int) -> bytes:
    """A picture as a JPEG no bigger than `limit` bytes, on light grey where it's see-through."""
    from PIL import Image
    im = Image.open(path).convert("RGBA")
    flat = Image.new("RGBA", im.size, (225, 225, 225, 255))
    flat.alpha_composite(im)
    flat = flat.convert("RGB")
    for side in (1600, 1200, 900, 700, 500, 350, 200):
        im = flat.copy()
        im.thumbnail((side, side), Image.LANCZOS)
        for q in (88, 78):
            b = io.BytesIO()
            im.save(b, "JPEG", quality=q)
            if b.tell() <= limit:
                break
        if b.tell() <= limit:
            break
    return b.getvalue()


if __name__ == "__main__" and sys.argv[1:2] == ["--small"]:
    print(json.dumps([base64.b64encode(small(p, int(sys.argv[2]))).decode() for p in sys.argv[3:]]))
elif __name__ == "__main__":
    print(base64.b64encode(picture(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 200)).decode())
