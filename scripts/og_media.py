"""
OG BOT songs and videos (kit 1.9.41; the owner, 2026-12-24: "I want full songs like suno and ability to make video like
muvio"). The drive server loads this file. Two jobs:

  MediaDesk   downloads the song and video models into ComfyUI on the docked Pocket 4 (pinned files, checked by size and
              SHA-256, resumed), only while the card is docked, online and not rendering;
  films       makes a whole music video by itself: every scene's picture, every clip, then one film with the song on it,
              so the phone that asked can sleep. A film carries on after a restart.

`python og_media.py --join spec.json` (ComfyUI's Python, which has PyAV) puts the clips and the song together.
`--last clip.mp4 picture.png seconds` saves the picture the next part of a continuous shot starts from.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error

HF = "https://huggingface.co/"
_WAN = HF + "Comfy-Org/Wan-2.2/resolve/5df3a4a3ed0628002308022198249dbbbd045d09/split_files/"
# (folder in ComfyUI/models, file, url, bytes, sha256). Licences checked 2026-12-24 for use in the UK: ACE Music V1 Flash
# (community licence: commercial use allowed under $500,000 a year, link to acemusic.ai on the screen), Wan 2.2
# (Apache 2.0), LTX-2.3 (community licence, free under $10M a year). Left out: MiniMax H3 (its licence excludes the UK),
# YuE2 (non-commercial only).
PACKS = {
    "song": [
        ("checkpoints", "ace_music_v1_flash_int8_convrot.safetensors",
         HF + "Comfy-Org/ACE-Music-V1-Flash/resolve/1979a25ee34ef091fe5db38db08f4d6ad0649d0f/checkpoints/ace_music_v1_flash_int8_convrot.safetensors",
         6916029163, "488199ccb20e60b094a89b4f0a1e3a1d490a474e82eafe81ccb7c8baaa7fa71f"),
    ],
    "video": [
        ("vae", "wan_2.1_vae.safetensors", _WAN + "vae/wan_2.1_vae.safetensors", 253815318,
         "2fc39d31359a4b0a64f55876d8ff7fa8d780956ae2cb13463b0223e15148976b"),
        ("loras", "wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors",
         _WAN + "loras/wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors", 1226977424,
         "d176c808d6fc461999b68e321efcb7501b20b8c3797523ed0df14f7d1deff11e"),
        ("loras", "wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors",
         _WAN + "loras/wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors", 1226977424,
         "024f21de095bc8fad9809ded3e9e49a2e170dcf27075da8145ba7d60d8aab7f9"),
        ("text_encoders", "umt5_xxl_fp8_e4m3fn_scaled.safetensors",
         _WAN + "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", 6735906897,
         "c3355d30191f1f066b26d93fba017ae9809dce6c627dda5f6a66eaa651204f68"),
        ("diffusion_models", "wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors",
         _WAN + "diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors", 14294742832,
         "6122e79d55e0f235698d11d657f3b196c5273c830da00b2b013c5a048d5e6a42"),
        ("diffusion_models", "wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors",
         _WAN + "diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors", 14294742832,
         "5471a457b6ac404202a5fbe6c11595a3d5641fc766b00f38763f72303fffc21e"),
    ],
    "sound": [
        ("latent_upscale_models", "ltx-2.3-spatial-upscaler-x2-1.1.safetensors",
         HF + "Lightricks/LTX-2.3/resolve/c1521179de480464f366a98a9d9b2acc4cc097b9/ltx-2.3-spatial-upscaler-x2-1.1.safetensors",
         995743560, "5f416311fa8172b65af67530758964708d29a317b830d689a51143b7f91913ed"),
        ("loras", "ltx_2.3_22b_distilled_1.1_lora_dynamic_fro09_avg_rank_111_bf16.safetensors",
         HF + "Comfy-Org/ltx-2.3/resolve/f20f3a54378001e5e6d642acc84719cc78addf4b/split_files/loras/ltx_2.3_22b_distilled_1.1_lora_dynamic_fro09_avg_rank_111_bf16.safetensors",
         2741024390, "31e0c0195fb841bf31af78e8b60858f489e87ddcea4a5239abc80943da65e3ac"),
        ("text_encoders", "gemma_3_12B_it_fp4_mixed.safetensors",
         HF + "Comfy-Org/ltx-2/resolve/ccde4ba417d7900669fd56dd292a883cee11ff37/split_files/text_encoders/gemma_3_12B_it_fp4_mixed.safetensors",
         9447702218, "aaca463d11e6d8d2a4bdb0d6299214c15ef78a3f73e0ef8113d5a9d0219b3f6d"),
        ("checkpoints", "ltx-2.3-22b-dev-fp8.safetensors",
         HF + "Lightricks/LTX-2.3-fp8/resolve/91eda216f820e5ecb3d17dc9fe3b7cdaf56b587d/ltx-2.3-22b-dev-fp8.safetensors",
         29145431166, "28606c5b5a06ce56f896d4dfcb20f212739e07a68fbe48e53638188449d26450"),
    ],
}
AUTO = ("song", "video")      # the owner asked for songs and videos; "sound" (42 GB, heavy for this laptop) is one press
KEEP_FREE_GB = 60             # never fill the drive
FILM_ID = re.compile(r"[A-Za-z0-9-]{6,64}")
MEDIA_FILE = re.compile(r"\.(mp4|webm|mov|mkv)$", re.I)
TYPES = {".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac", ".mp4": "video/mp4", ".webm": "video/webm", ".png": "image/png"}
CLIP_TIMEOUT_S = 40 * 60
LOST_S = 90
MAX_SCENES = 120


class Paused(OSError):
    """The download has to wait (a render, game mode, offline, undocked). It carries on from where it was."""


def inside(base: str, *parts: str) -> str | None:
    base = os.path.realpath(base)
    path = os.path.realpath(os.path.join(base, *parts))
    return path if path.startswith(base + os.sep) else None


def media_ready(docked: bool, forge_off: bool, online: bool, rendering: bool) -> str:
    """Whether a model download may run now: "go", or what it waits for. Pure + tested."""
    if not docked:
        return "waiting for the RTX 5080 (beast mode)"
    if forge_off:
        return "waiting: the Forge is off (game mode)"
    if not online:
        return "waiting for the internet"
    if rendering:
        return "waiting for the render to finish"
    return "go"


def history_files(entry: dict | None) -> list[dict]:
    """Every file a finished ComfyUI run saved. Pure + tested."""
    return [{k: str(f.get(k) or "") for k in ("filename", "subfolder", "type")}
            for out in ((entry or {}).get("outputs") or {}).values() if isinstance(out, dict)
            for group in out.values() if isinstance(group, list)
            for f in group if isinstance(f, dict) and f.get("filename")]


def history_error(entry: dict | None) -> str:
    st = (entry or {}).get("status") or {}
    for m in st.get("messages") or []:
        if isinstance(m, (list, tuple)) and len(m) > 1 and m[0] == "execution_interrupted":
            return "Stopped."
        if isinstance(m, (list, tuple)) and len(m) > 1 and m[0] == "execution_error":
            return str((m[1] or {}).get("exception_message") or "the image engine stopped")[:300]
    return "the image engine stopped" if st.get("status_str") == "error" else ""


def fill_picture(graph, name: str):
    """Put the finished scene picture where the clip's graph says "{{picture}}". Pure + tested."""
    if isinstance(graph, dict):
        return {k: fill_picture(v, name) for k, v in graph.items()}
    if isinstance(graph, list):
        return [fill_picture(v, name) for v in graph]
    return name if graph == "{{picture}}" else graph


def check_film(b: dict) -> str:
    """What's wrong with a film request, or "". Pure + tested."""
    if not FILM_ID.fullmatch(str(b.get("id") or "")):
        return "the film needs an id"
    scenes = b.get("scenes")
    if not isinstance(scenes, list) or not 1 <= len(scenes) <= MAX_SCENES:
        return f"send 1 to {MAX_SCENES} scenes"
    for s in scenes:
        if not isinstance(s, dict) or not isinstance(s.get("clip"), dict) or not isinstance(s.get("picture") or {}, dict):
            return "each scene needs its clip"
    if b.get("song") is not None and not isinstance(b["song"], dict):
        return "the song isn't a file"
    try:
        if not 1 <= float(b.get("cut") or 0) <= 30:
            return "the cut length must be 1 to 30 seconds"
    except (TypeError, ValueError):
        return "the cut length must be a number"
    return ""


def clips_left_note(took: list[float], left: int) -> str:
    """How long the rest will take, from the clips this card has just made. The first one also loads the models, so it only
    counts until there's another. Pure + tested."""
    if not took:
        return ""
    each = took[1:] or took
    mins = max(1, round(sum(each) / len(each) * left / 60))
    return f" · about {f'{mins // 60} h {mins % 60} min' if mins >= 60 else f'{mins} min'} left"


class MediaDesk:
    def __init__(self, here: str, root: str, log=print, *, download=None, gate=lambda: "go", comfy=None,
                 before=lambda stage: None, queued=lambda tag, pid: None, tell=lambda job: None, made=lambda sid, f: None,
                 clock=time.time, line=None):
        self.line = line  # the RTX 5080's line, shared with Print 3D (kit 1.9.58)
        self.here, self.log, self.download, self.gate, self.comfy_call = here, log, download, gate, comfy
        self.before, self.queued, self.tell, self.made, self.clock = before, queued, tell, made, clock
        self.portable = os.path.join(root, "ComfyUI_windows_portable")
        self.python = os.path.join(self.portable, "python_embeded", "python.exe")
        self.comfy = os.path.join(self.portable, "ComfyUI")
        self.root = root
        self.want_file = os.path.join(here, "logs", "media.json")
        self.films_dir = os.path.join(here, "logs", "films")
        self.lock = threading.Lock()
        self.note: dict = {}
        self.films: dict[str, dict] = {}
        self.working: set[str] = set()
        self.one_film = threading.Lock()
        self.poll_s = 3.0
        self.want = list(AUTO)
        self.pace: dict[str, float] = {}
        try:
            with open(self.want_file, encoding="utf-8") as f:
                d = json.load(f)
            self.want += [p for p in d.get("want") or [] if p in PACKS and p not in self.want]
            self.pace = {str(k): float(v) for k, v in (d.get("pace") or {}).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            pass

    # ── models ────────────────────────────────────────────────────────────────
    def installed(self) -> bool:
        return os.path.exists(self.python)

    def have(self, m: tuple) -> bool:
        p = os.path.join(self.comfy, "models", m[0], m[1])
        # Files only get their final name after the checksum passed, so being there is enough when a size isn't pinned.
        return os.path.exists(p) and (not m[3] or os.path.getsize(p) == m[3])

    def missing(self, pack: str) -> list[tuple]:
        return [m for m in PACKS[pack] if not self.have(m)]

    def comfy_version(self) -> str:
        try:
            with open(os.path.join(self.comfy, "comfyui_version.py"), encoding="utf-8") as f:
                m = re.search(r'__version__ = "([\d.]+)"', f.read())
            return m.group(1) if m else ""
        except OSError:
            return ""

    def status(self) -> dict:
        has = self.installed()
        packs = {p: {"ready": has and not self.missing(p), "wanted": p in self.want,
                     "gb": round(sum(m[3] for m in PACKS[p]) / 1e9, 1)} for p in PACKS}
        return {"comfy": has, "comfy_version": self.comfy_version(), "packs": packs, "pace": self.pace, **self.note}

    def get(self, pack: str) -> dict:
        """The owner pressed Get: this pack downloads too, as soon as the card is free."""
        if pack not in PACKS:
            return {**self.status(), "error": "unknown models"}
        with self.lock:
            if pack not in self.want:
                self.want.append(pack)
                self._remember()
        return self.status()

    def _remember(self) -> None:
        os.makedirs(os.path.dirname(self.want_file), exist_ok=True)
        with open(self.want_file, "w", encoding="utf-8") as f:
            json.dump({"want": [p for p in self.want if p not in AUTO], "pace": self.pace}, f)

    def fetch_next(self) -> str:
        """Download the next missing file. "done" (nothing left), "ok" (one more is in) or "wait"."""
        if not self.installed():
            self.note = {"note": "ComfyUI isn't on this computer"}
            return "done"
        todo = [(p, m) for p in PACKS if p in self.want for m in self.missing(p)]
        if not todo:
            self.note = {"note": "ready"}
            return "done"
        pack, (folder, name, url, size, sha) = todo[0]
        why = self.gate()
        path = os.path.join(self.comfy, "models", folder, name)
        if why == "go":
            try:
                free = shutil.disk_usage(self.root).free / 1e9
                part = os.path.getsize(path + ".part") / 1e9 if os.path.exists(path + ".part") else 0
            except OSError:
                free, part = 0.0, 0.0
            if free < size / 1e9 - part + KEEP_FREE_GB:
                why = f"not enough space: {free:.0f} GB free, it keeps {KEEP_FREE_GB} GB clear"
        if why != "go":
            self.note = {"note": why, "pack": pack, "files_left": len(todo)}
            return "wait"
        looked = [self.clock()]

        def tick(n: int) -> None:
            self.note = {"note": "downloading", "pack": pack, "files_left": len(todo), "done_mb": n // 10**6,
                         "total_mb": size // 10**6}
            if self.clock() - looked[0] > 10:
                looked[0] = self.clock()
                w = self.gate()
                if w != "go":
                    raise Paused(w)
        self.log(f"Songs and videos: downloading {name}")
        self.note = {"note": "downloading", "pack": pack, "files_left": len(todo), "total_mb": size // 10**6}
        try:
            self.download(url, path, size, sha, tick)
        except Paused as e:
            self.note = {"note": str(e), "pack": pack, "files_left": len(todo)}
            return "wait"
        self.log(f"Songs and videos: {name} is in")
        return "ok"

    def loop(self) -> None:
        for f in self.unfinished():
            self._go(f)
        time.sleep(90)
        while True:
            wait = 60.0
            try:
                got = self.fetch_next()
                wait = 0 if got == "ok" else 60 if got == "wait" else 300
            except Exception as e:  # noqa: BLE001
                self.log(f"Songs and videos download: {e}")
                self.note = {"note": f"trying again in 10 minutes: {str(e)[:160]}"}
                wait = 600
            time.sleep(wait)

    def busy(self) -> bool:
        return self.note.get("note") == "downloading" or bool(self.working)

    # ── films ─────────────────────────────────────────────────────────────────
    def _film_path(self, fid: str) -> str:
        return os.path.join(self.films_dir, fid + ".json")

    def _save(self, f: dict) -> None:
        os.makedirs(self.films_dir, exist_ok=True)
        p = self._film_path(f["id"])
        with open(p + ".tmp", "w", encoding="utf-8") as fh:
            json.dump(f, fh)
        os.replace(p + ".tmp", p)

    def _load(self, fid: str) -> dict | None:
        if not FILM_ID.fullmatch(fid):
            return None
        if fid in self.films:
            return self.films[fid]
        try:
            with open(self._film_path(fid), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def unfinished(self) -> list[dict]:
        try:
            names = [n[:-5] for n in os.listdir(self.films_dir) if n.endswith(".json")]
        except OSError:
            return []
        return [f for f in (self._load(n) for n in names) if f and f.get("state") == "running"]

    def film(self, fid: str) -> dict | None:
        f = self._load(fid)
        if not f:
            return None
        return {k: f.get(k) for k in ("id", "state", "step", "error", "file", "notes")} | {
            "scenes": [{"id": s.get("id"), "picture": s.get("picture_file"), "clip": s.get("clip_file"),
                        "error": s.get("error") or ""} for s in f["scenes"]]}

    def start_film(self, b: dict) -> tuple[int, dict]:
        bad = check_film(b)
        if bad:
            return 400, {"error": bad}
        if not self.installed():
            return 503, {"error": "Making a video needs the computer with ComfyUI (the docked Pocket 4)."}
        fid = str(b["id"])
        if self._load(fid):
            return 409, {"error": "That film has already started."}
        if b.get("song") and not self._path(b["song"]):
            return 400, {"error": "The song isn't on this computer any more. Make it again."}
        f = {"id": fid, "title": str(b.get("title") or "Music video")[:200], "chat": str(b.get("chat") or ""),
             "cut": float(b["cut"]), "pace": str(b.get("pace") or "")[:60], "song": b.get("song"), "state": "running", "step": "Starting", "error": "",
             "file": None, "notes": [], "created": int(self.clock()),
             "scenes": [{"id": s.get("id") or i, "picture": s.get("picture") or None, "clip": s["clip"],
                         "follow": s.get("follow") is True,
                         "picture_file": s.get("picture_file") if isinstance(s.get("picture_file"), dict) else None}
                        for i, s in enumerate(b["scenes"], 1)]}
        self._save(f)
        self._go(f)
        return 200, {"id": fid, "state": "running"}

    def _go(self, f: dict) -> None:
        with self.lock:
            if f["id"] in self.working:
                return
            self.working.add(f["id"])
            self.films[f["id"]] = f
        threading.Thread(target=self._film, args=(f,), daemon=True).start()

    def _path(self, f: dict | None) -> str | None:
        folder = {"output": "output", "temp": "temp", "input": "input"}.get(str((f or {}).get("type") or "output"))
        p = inside(os.path.join(self.comfy, folder), str(f.get("subfolder") or ""), str(f.get("filename") or "")) if f and folder else None
        return p if p and os.path.isfile(p) else None

    def finished(self, f: dict) -> tuple[str, str] | None:
        """A song, video or picture ComfyUI saved: (path, type). Its output folder only."""
        kind = TYPES.get(os.path.splitext(str(f.get("filename") or ""))[1].lower())
        p = self._path({**f, "type": "output"}) if kind else None
        return (p, kind) if p else None

    def _say(self, f: dict, step: str) -> None:
        """Tell the job history. Raises when it was stopped from any device."""
        f["step"] = step
        j = self.tell({"id": f["id"], "kind": "video", "title": f["title"], "step": step, "state": "running"})
        if j and j.get("state") == "stopped":
            raise InterruptedError("Stopped.")

    def _render(self, f: dict, graph: dict, step: str) -> dict:
        """Run one graph to its end. Waits for ComfyUI when it's off (undocked, restarting). Returns its history entry."""
        tries = 0
        while True:
            self._say(f, step)
            try:
                self.before("picture" if step.startswith("Picture") else "clip")
                pid = self.comfy_call("/prompt", {"prompt": graph, "client_id": "og-film"})["prompt_id"]
            except urllib.error.HTTPError as e:
                raise RuntimeError("ComfyUI refused it: " + refusal(e)) from None
            except (OSError, KeyError, ValueError):
                self._say(f, "Waiting for the RTX 5080. It carries on by itself once it's docked.")
                time.sleep(self.poll_s * 5)
                continue
            total = sum(1 + bool(s["picture"]) for s in f["scenes"])
            self.queued({"id": f["id"], "kind": "video", "title": f["title"], "total": total, "chat": f["chat"]}, pid)
            t0, lost = self.clock(), None
            while True:
                time.sleep(self.poll_s)
                try:
                    self._say(f, step)
                except InterruptedError:
                    self._cancel(pid)
                    raise
                try:
                    h = (self.comfy_call(f"/history/{pid}") or {}).get(pid)
                    q = {} if h else self.comfy_call("/queue")
                except Exception:  # noqa: BLE001 — busy, restarting or undocked
                    h, q = None, {}
                if h and ((h.get("status") or {}).get("completed") is not None or h.get("outputs")):
                    return h
                there = any(r[1] == pid for k in ("queue_running", "queue_pending") for r in q.get(k) or [])
                lost = None if there else lost or self.clock()
                if lost and self.clock() - lost > LOST_S:
                    break  # ComfyUI restarted and forgot it
                if self.clock() - t0 > CLIP_TIMEOUT_S:
                    self._cancel(pid)
                    raise RuntimeError("it took over 40 minutes")
            tries += 1
            if tries >= 3:
                raise RuntimeError("the image engine kept stopping")

    def _cancel(self, pid: str) -> None:
        try:
            self.comfy_call("/queue", {"delete": [pid]})
            if any(r[1] == pid for r in self.comfy_call("/queue").get("queue_running") or []):
                self.comfy_call("/interrupt", {})
        except Exception:  # noqa: BLE001
            pass

    def _turn(self, f: dict):
        """One film at a time, and never beside a 3D print."""
        if self.line is None:
            return self.one_film
        return self.line.turn(self.line.join(), say=lambda words: self._say(f, words))

    def _film(self, f: dict) -> None:
        n = len(f["scenes"])
        took: list[float] = []
        try:
            with self._turn(f):
                # All the pictures first, then all the clips: the card swaps its big models once, not once a scene.
                for i, s in enumerate(f["scenes"], 1):
                    if s["picture"] and not s["picture_file"] and not s.get("error"):
                        h = self._render(f, s["picture"], f"Picture {i} of {n}")
                        pics = [x for x in history_files(h) if x["type"] == "output"]
                        s["picture_file"] = pics[0] if pics else None
                        if not pics:
                            s["error"] = history_error(h) or "no picture came back"
                        self._save(f)
                for i, s in enumerate(f["scenes"], 1):
                    if s.get("clip_file") or s.get("error"):
                        continue
                    left = clips_left_note(took, n - i + 1)
                    try:
                        if s.get("follow") and i > 1:
                            s["picture_file"] = self._carry_on(f, f["scenes"][i - 2], i)
                        pic = s["picture_file"]
                        name = f"{pic['subfolder']}/{pic['filename']}".lstrip("/") + f" [{pic['type'] or 'output'}]" if pic else ""
                        t0 = self.clock()
                        h = self._render(f, fill_picture(s["clip"], name), f"Clip {i} of {n}{left}")
                        took.append(self.clock() - t0)
                        if f.get("pace") and len(took) > 1:  # the first one also loads the models
                            with self.lock:
                                self.pace[f["pace"]] = round(sum(took[1:]) / len(took[1:]), 1)
                                self._remember()
                        clips = [x for x in history_files(h) if MEDIA_FILE.search(x["filename"])]
                        s["clip_file"] = clips[0] if clips else None
                        if not clips:
                            s["error"] = history_error(h) or "no clip came back"
                    except RuntimeError as e:
                        s["error"] = str(e)[:300]
                    self._save(f)
                    if s.get("error") and i == 1:
                        raise RuntimeError("The first clip failed, so the rest weren't tried: " + s["error"])
                self._join(f)
        except InterruptedError:
            f.update(state="stopped", error="")
        except Exception as e:  # noqa: BLE001
            self.log(f"Music video stopped: {e}")
            f.update(state="failed", error=str(e)[:300])
        try:
            f["step"] = ""
            self._save(f)
            if f["state"] == "done":
                self.made(f["id"], f["file"])
            self.tell({"id": f["id"], "kind": "video", "title": f["title"], "state": f["state"], "error": f["error"]})
        finally:
            self.working.discard(f["id"])

    def _python(self, args: list[str], timeout: int):
        return subprocess.run([self.python, "-s", os.path.join(self.here, "og_media.py"), *args], capture_output=True,
                              text=True, timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    def _carry_on(self, f: dict, before: dict, i: int) -> dict:
        """A continuous shot: this part starts from the picture the part before it ended on."""
        clip = self._path(before.get("clip_file"))
        if not clip:
            raise RuntimeError("The part before it is missing, so the shot can't carry on.")
        name = f"og-film-{f['id'][:20]}-{i}.png"
        r = self._python(["--last", clip, os.path.join(self.comfy, "input", name), str(f["cut"])], 300)
        if r.returncode:
            raise RuntimeError("Couldn't read the end of the last part: " + (r.stderr or "").strip()[-200:])
        return {"filename": name, "subfolder": "", "type": "input"}

    def _join(self, f: dict) -> None:
        good = [p for p in (self._path(s.get("clip_file")) for s in f["scenes"]) if p]
        if not good:
            raise RuntimeError(next((s["error"] for s in f["scenes"] if s.get("error")), "") or "None of the clips were made.")
        bad = len(f["scenes"]) - len(good)
        f["notes"] = [f"{bad} of {len(f['scenes'])} scenes didn't come out, so the others cover them."] if bad else []
        self._say(f, "Putting the clips and the song together")
        out = {"filename": f"music_video_{f['id'][:8]}.mp4", "subfolder": "video", "type": "output"}
        os.makedirs(os.path.join(self.comfy, "output", "video"), exist_ok=True)
        path = os.path.join(self.comfy, "output", "video", out["filename"])
        song = self._path(f["song"]) if f["song"] else None
        if f["song"] and not song:
            raise RuntimeError("The song isn't on this computer any more.")
        spec = os.path.join(self.films_dir, f["id"] + ".join")
        with open(spec, "w", encoding="utf-8") as fh:
            json.dump({"clips": good, "song": song, "cut": f["cut"], "out": path}, fh)
        r = self._python(["--join", spec], 3600)
        os.remove(spec)
        if r.returncode or not os.path.isfile(path):
            raise RuntimeError("The clips didn't join: " + (r.stderr or r.stdout or "no reason given").strip()[-250:])
        f.update(state="done", file=out)


def refusal(e) -> str:
    """Why ComfyUI refused a graph, from its answer."""
    try:
        d = json.loads(e.read())
        node = next(iter((d.get("node_errors") or {}).values()), None)
        err = (node or {}).get("errors") or [d.get("error") or {}]
        return f"{(node or {}).get('class_type') or ''} {err[0].get('message') or ''} {err[0].get('details') or ''}".strip()[:250]
    except Exception:  # noqa: BLE001
        return f"HTTP {getattr(e, 'code', '?')}"


# ── run under ComfyUI's Python ──────────────────────────────────────────────────
RATE = 48000


def sound(path: str, av, np, seconds: float | None = None):
    """A file's sound as [2, samples] at 48 kHz (cut or padded to `seconds`), or None when it has none."""
    parts = []
    with av.open(path) as c:
        if not c.streams.audio:
            return None
        to = av.AudioResampler(format="fltp", layout="stereo", rate=RATE)
        for f in c.decode(audio=0):
            parts += [g.to_ndarray() for g in to.resample(f)]
        parts += [g.to_ndarray() for g in to.resample(None)]
    got = np.concatenate(parts, axis=1) if parts else np.zeros((2, 0), np.float32)
    if seconds is not None:
        n = round(seconds * RATE)
        got = np.pad(got[:, :n], ((0, 0), (0, max(0, n - got.shape[1]))))
    return got


def join(spec: dict) -> dict:
    """One film from the clips, each on screen for `cut` seconds. With a song the film is exactly as long as the song: the
    clips go round again if they run out. Without one, the clips keep their own sound. A short clip holds its last frame."""
    from fractions import Fraction

    import av
    import numpy as np

    clips, cut = spec["clips"], float(spec["cut"])
    with av.open(clips[0]) as c:
        v = c.streams.video[0]
        fps = Fraction(v.average_rate or 24).limit_denominator(1001)
        width, height = v.codec_context.width // 2 * 2, v.codec_context.height // 2 * 2
    if spec.get("song"):
        wave = sound(spec["song"], av, np)
        if wave is None or not wave.shape[1]:
            raise ValueError("the song file has no sound in it")
        length = wave.shape[1] / RATE
    else:
        length = cut * len(clips)
        own = [sound(p, av, np, cut) for p in clips]
        quiet = np.zeros((2, round(cut * RATE)), np.float32)
        wave = np.concatenate([quiet if w is None else w for w in own], axis=1) if any(w is not None for w in own) else None
    part = spec["out"] + ".part.mp4"
    out = av.open(part, "w", options={"movflags": "+faststart"})
    vs = out.add_stream("libx264", rate=fps, options={"crf": "17", "preset": "medium"})
    vs.codec_context.width, vs.codec_context.height, vs.codec_context.pix_fmt = width, height, "yuv420p"
    audio, heard = None, 0
    if wave is not None:
        audio = out.add_stream("aac", rate=RATE)
        audio.codec_context.bit_rate, audio.codec_context.layout = 256_000, "stereo"

    def play_to(sample: int) -> None:
        """Write the sound as far as the picture has got, so the file is well mixed for streaming."""
        nonlocal heard
        while audio and heard < min(sample, wave.shape[1]):
            f = av.AudioFrame.from_ndarray(np.ascontiguousarray(wave[:, heard:heard + 1024]), format="fltp", layout="stereo")
            f.sample_rate, f.pts, f.time_base = RATE, heard, Fraction(1, RATE)
            heard += f.samples
            out.mux(audio.encode(f))

    total, i, slot = max(1, round(length * fps)), 0, 0
    while i < total:
        end = min(total, round((slot + 1) * cut * fps))
        first, shown = i, None
        with av.open(clips[slot % len(clips)]) as c:
            for f in c.decode(video=0):
                # Hold each picture until its own time in the clip has passed.
                until = first + (round(f.time * fps) if f.time is not None else i - first) + 1
                shown = f.reformat(width=width, height=height, format="yuv420p").to_ndarray()
                while i < min(until, end):
                    i = put(out, vs, shown, i, av)
                if i >= end:
                    break
        if shown is None:
            raise ValueError("a clip has no pictures in it")
        while i < end:
            i = put(out, vs, shown, i, av)
        play_to(round(i / fps * RATE))
        slot += 1
    if audio:
        play_to(wave.shape[1])
        out.mux(audio.encode())
    out.mux(vs.encode())
    out.close()
    os.replace(part, spec["out"])
    return {"ok": True, "seconds": round(length, 2), "frames": total}


def last_frame(src: str, dst: str, at: float) -> dict:
    """The picture a clip shows at `at` seconds (or its last one): the next part of a continuous shot starts from it."""
    import av
    shown = None
    with av.open(src) as c:
        for f in c.decode(video=0):
            if shown is not None and f.time is not None and f.time > at + 1e-3:
                break
            shown = f
        if shown is None:
            raise ValueError("the clip has no pictures in it")
        shown.to_image().save(dst)
    return {"ok": True}


def put(out, vs, shown, i: int, av) -> int:
    from fractions import Fraction
    f = av.VideoFrame.from_ndarray(shown, format="yuv420p")
    f.pts, f.time_base = i, Fraction(1, 1) / vs.codec_context.framerate
    out.mux(vs.encode(f))
    return i + 1


if __name__ == "__main__":
    if sys.argv[1:2] == ["--join"]:
        with open(sys.argv[2], encoding="utf-8") as fh:
            print(json.dumps(join(json.load(fh))))
    elif sys.argv[1:2] == ["--last"]:
        print(json.dumps(last_frame(sys.argv[2], sys.argv[3], float(sys.argv[4]))))
