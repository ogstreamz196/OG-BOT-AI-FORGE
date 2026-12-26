#!/usr/bin/env python3
"""
OG-BOT drive server  (<drive>:\\OFFLINE AI\\OG-BOT\\og-drive-server.py)

Everything runs from the drive; the website (offline.ogbot.co.uk) is only the front end.
On start this:
  1. scans the hardware: RTX 5080 found -> "ultra" tier (<=14B models fully in VRAM),
     otherwise "handheld" (7-8B models on the Ryzen AI 9 / Radeon 890M),
  2. starts Ollama with settings tuned for that tier, and ComfyUI if it's on the drive,
  3. serves http://127.0.0.1:11500 : /og/status, /ollama/*, /comfy/*  (CORS for the studio),
  4. whenever the internet is available: opens a Cloudflare quick tunnel and registers its
     address with the studio's database, so the website can reach the drive from any device,
  5. once a week when online: refreshes the roster models (only the roster: never >14B).

Requests through the tunnel must carry a signed-in D.EV account's token (checked with
Supabase). Requests from this laptop itself need no token, so it all works offline.
Standard library only (Python 3.8+).
"""
from __future__ import annotations

import base64
import contextlib
import ctypes
import hashlib
import http.client
import io
import json
import os
import platform
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

VERSION = "1.9.59"
HERE = os.path.dirname(os.path.abspath(__file__))          # ...\OFFLINE AI\OG-BOT
ROOT = os.path.dirname(HERE)                               # ...\OFFLINE AI
PORT = 11500
OLLAMA_PORT = 11434
COMFY_PORT = 8188
IS_WIN = os.name == "nt"

DEFAULT_CONFIG = {
    "supabase_url": "https://hukxeaewihywbkstkgyf.supabase.co",
    "supabase_key": "sb_publishable_bODYUbyzyXONVaERogULBw_-_6nfdrq",  # public by design
    "drive_key": "",                                                  # from Setup Guide -> Pair drive
    "allowed_emails": ["ogstreamz196@gmail.com", "ogbot196@gmail.com"],
    "remote": True,
    "auto_update_models": True,
    "machine": "",  # "intel" or "pocket"; empty = worked out from the CPU (Intel -> intel, else pocket)
}

# The owner's roster. Ultra = RTX 5080 (16 GB): <=14B so every layer stays on CUDA0.
# Coding never downgrades: qwen2.5-coder:14b and deepseek-r1:14b run in both tiers (in RAM when
# portable). Heavy media (ComfyUI) only runs docked.
CORE = ["qwen2.5-coder:14b", "deepseek-r1:14b", "qwen2.5:14b", "mistral-nemo:12b", "dolphin3:8b", "llama3.2:3b"]
# Kit 1.9.24 (the owner, 2026-12-23: "download new model when it connects"): gpt-oss:20b is a mixture-of-experts
# model shipped in 4-bit (about 13 GB, 3.6B parameters at work per word), so it fits the 16 GB card like a 14B even
# though its name says 20b. It downloads by itself the first time beast mode is on (`beast_loop`) and becomes the
# warm coder there; qwen2.5-coder:14b stays as the fallback.
BEAST = ["gpt-oss:20b"]
# Kit 1.9.42: the model that looks at Print 3D's photos and says what the object is and how big (Apache 2.0, 6.2 GB).
# Same tag as VISION_MODEL in src/lib/object-look.ts. Never the chat or warm model.
SEES = ["qwen3-vl:8b-instruct"]
# Kit 1.9.45 (the owner, 2026-12-25: "Download the model it wants if my beast mode can handle it"): the Song card's lyric
# writer (LYRIC_ENGINES[0] in src/lib/mv-pipeline.ts, about 9 GB). It's in CORE, but a home whose first download didn't
# finish never got it, so beast mode makes sure of it too.
WRITES = ["qwen2.5:14b"]
FITS_LIKE_B = {"gpt-oss:20b": 14}  # tag -> the size it behaves like on the 16 GB card
BEAST_FREE_GB = 25  # never start a beast download with less free space than this on the models drive
ROSTER = {
    "ultra": CORE + ["phi4:14b", "gemma4:12b", "llama3.2-vision:11b"] + SEES + BEAST,
    "handheld": CORE + ["qwen2.5-coder:7b", "qwen2.5:7b", "deepseek-r1:8b", "hermes3:8b", "nomic-embed-text:latest"],
}
MAX_PARAMS_B = 14
# Kit 1.9.6 (the owner, 2026-12-17: "install the smooth models on Intel"): a computer with no graphics card and a
# small processor (the Intel PC: 4 cores / 8 threads, 24 GB) runs 3-4B models smoothly and 14B at a crawl. It gets
# these by itself, and tells the studio to auto-pick only up to SMOOTH_MAX_B. qwen2.5:1.5b is the OG SIGNAL ENGINE's
# model, so the engine can use this Ollama instead of running its own.
SMOOTH = ["qwen2.5-coder:3b", "qwen3:4b", "phi4-mini", "llama3.2:3b", "qwen2.5:3b", "gemma3:4b", "qwen2.5:1.5b"]
SMOOTH_MAX_B = 4
SMOOTH_THREADS = 8  # this many processor threads or fewer, with no NVIDIA card = smooth mode


def smooth_mode(gpus: list[dict], threads: int | None) -> bool:
    """CPU-only with a small processor: keep the AI to small, fast models. Pure + tested."""
    return not gpus and bool(threads) and threads <= SMOOTH_THREADS

ALLOWED_ORIGINS = re.compile(
    # Kit 1.9.27 (the owner, 2026-12-24: "Stick to my offline, plan is to move away from lovable"): only the studio's own
    # address and this computer. No lovable.app address can reach the drive server.
    r"^(https://offline\.ogbot\.co\.uk|http://(localhost|127\.0\.0\.1)(:\d+)?)$"
)

sys.path.insert(0, HERE)
try:
    from og_self_repair import SelfRepair  # OG BOT fixes the app it lives in
except Exception:  # noqa: BLE001
    SelfRepair = None  # type: ignore[assignment,misc]
repair = None  # set in main()

state: dict = {"hardware": {}, "tier": "handheld", "public_url": None, "online": False,
               "registered": False, "remote_note": "", "last_update": None, "log": [],
               "gpu_owner": None}
# ComfyUI keeper: when it was last started and its recent restarts (it restarts itself after a crash).
comfy_keep: dict = {"started_at": None, "restarts": []}
_token_cache: dict[str, tuple[str, float]] = {}


def log(msg: str) -> None:
    line = f"{time.strftime('%H:%M:%S')} {msg}"
    print(line, flush=True)
    state["log"] = (state["log"] + [line])[-50:]


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    path = os.path.join(HERE, "og-drive.json")
    try:
        with open(path, encoding="utf-8") as f:
            cfg.update(json.load(f))
    except FileNotFoundError:
        pass
    except Exception as e:  # noqa: BLE001
        log(f"og-drive.json unreadable ({e}); using defaults")
    return cfg


# ── 1. hardware scan ───────────────────────────────────────────────────────────
def find_exe(*candidates: str) -> str | None:
    for c in candidates:
        if os.path.isabs(c) and os.path.exists(c):
            return c
        w = shutil.which(c)
        if w:
            return w
    return None


def ram_gb() -> float | None:
    try:
        if IS_WIN:
            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("a", ctypes.c_ulonglong * 6)]
            m = MS()
            m.dwLength = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))  # type: ignore[attr-defined]
            return round(m.ullTotalPhys / 2**30, 1)
        return round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1)
    except Exception:  # noqa: BLE001
        return None


def parse_nvidia_smi(out: str) -> list[dict]:
    """Rows of `nvidia-smi --query-gpu=name,memory.total,driver_version --format=csv,noheader,nounits`."""
    gpus = []
    for line in out.strip().splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) >= 2 and parts[1].replace(".", "").isdigit():
            gpus.append({"name": parts[0], "vram_gb": round(float(parts[1]) / 1024, 1),
                         "driver": parts[2] if len(parts) > 2 else ""})
    return gpus


def choose_tier(gpus: list[dict]) -> str:
    """Ultra when an NVIDIA GPU with ~16 GB+ is present (the RTX 5080 eGPU), else handheld."""
    return "ultra" if any(g["vram_gb"] >= 15 for g in gpus) else "handheld"


def scan_hardware(quiet: bool = False) -> dict:
    smi = find_exe("nvidia-smi", r"C:\Windows\System32\nvidia-smi.exe")
    gpus: list[dict] = []
    if smi:
        try:
            out = subprocess.run([smi, "--query-gpu=name,memory.total,driver_version",
                                  "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=15).stdout
            gpus = parse_nvidia_smi(out)
        except Exception as e:  # noqa: BLE001
            log(f"nvidia-smi failed: {e}")
    tier = choose_tier(gpus)
    best = max(gpus, key=lambda g: g["vram_gb"]) if gpus else None
    hw = {
        "gpu": best["name"] if best else None,
        "vram_gb": best["vram_gb"] if best else 0,
        "rtx5080": bool(best and "5080" in best["name"]),
        "gpus": gpus,
        "cpu": platform.processor() or platform.machine(),
        "ram_gb": ram_gb(),
        "os": platform.platform(),
        "tier": tier,
        "max_params_b": SMOOTH_MAX_B if smooth_mode(gpus, os.cpu_count()) else MAX_PARAMS_B,
        "smooth": smooth_mode(gpus, os.cpu_count()),
        "cpu_threads": os.cpu_count(),
        "media_render": tier == "ultra",
        "scanned_at": int(time.time()),
    }
    hw["machine"] = machine_id(hw)
    label = f"{hw['gpu']} {hw['vram_gb']} GB" if best else "no NVIDIA GPU (eGPU not connected)"
    if not quiet:
        log(f"Hardware: {label} · RAM {hw['ram_gb']} GB -> {tier.upper()} tier")
    return hw


def parse_gpu_live(out: str) -> dict | None:
    """First row of `nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu`."""
    for line in out.strip().splitlines():
        p = [x.strip() for x in line.split(",")]
        try:
            return {"gpu_pct": float(p[0]), "vram_used_gb": round(float(p[1]) / 1024, 1),
                    "vram_total_gb": round(float(p[2]) / 1024, 1), "temp_c": float(p[3])}
        except (ValueError, IndexError):
            continue
    return None


_cpu_prev: tuple[float, float] | None = None


def _cpu_times() -> tuple[float, float] | None:
    """(idle, total) since boot."""
    try:
        if IS_WIN:
            idle, kern, user = (ctypes.c_ulonglong(), ctypes.c_ulonglong(), ctypes.c_ulonglong())
            ctypes.windll.kernel32.GetSystemTimes(ctypes.byref(idle), ctypes.byref(kern), ctypes.byref(user))  # type: ignore[attr-defined]
            return float(idle.value), float(kern.value + user.value)  # kernel time includes idle
        with open("/proc/stat") as f:
            v = [float(x) for x in f.readline().split()[1:]]
        return v[3] + (v[4] if len(v) > 4 else 0), sum(v)
    except Exception:  # noqa: BLE001
        return None


def cpu_pct() -> float | None:
    global _cpu_prev
    now = _cpu_times()
    prev, _cpu_prev = _cpu_prev, now
    if not now or not prev or now[1] <= prev[1]:
        return None
    return round(100 * (1 - (now[0] - prev[0]) / (now[1] - prev[1])), 1)


def ram_pct() -> float | None:
    try:
        if IS_WIN:
            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("a", ctypes.c_ulonglong * 6)]
            m = MS()
            m.dwLength = ctypes.sizeof(MS)
            ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))  # type: ignore[attr-defined]
            return float(m.dwMemoryLoad)
        info = {}
        with open("/proc/meminfo") as f:
            for line in f:
                k, v = line.split(":", 1)
                info[k] = float(v.split()[0])
        return round(100 * (1 - info["MemAvailable"] / info["MemTotal"]), 1)
    except Exception:  # noqa: BLE001
        return None


def drive_identity(path: str = ROOT) -> dict:
    """The drive's own fingerprint (volume serial), label and space, for USB Sentinel."""
    serial, label = None, ""
    try:
        if IS_WIN:
            drive = os.path.splitdrive(os.path.abspath(path))[0] + "\\"
            name, ser = ctypes.create_unicode_buffer(261), ctypes.c_ulong()
            if ctypes.windll.kernel32.GetVolumeInformationW(drive, name, 261, ctypes.byref(ser), None, None, None, 0):  # type: ignore[attr-defined]
                serial = f"{ser.value >> 16:04X}-{ser.value & 0xFFFF:04X}"
                label = name.value
        else:
            st = os.statvfs(path)
            fsid = getattr(st, "f_fsid", 0) or os.stat(path).st_dev
            serial = f"{(fsid >> 16) & 0xFFFF:04X}-{fsid & 0xFFFF:04X}"
            label = os.path.basename(os.path.dirname(os.path.abspath(path))) or "drive"
    except Exception:  # noqa: BLE001
        pass
    total = free = None
    try:
        du = shutil.disk_usage(path)
        total, free = round(du.total / 2**30, 1), round(du.free / 2**30, 1)
    except OSError:
        pass
    return {"serial": serial, "label": label, "total_gb": total, "free_gb": free, "kit": VERSION}


PROJECTS_MAX_BYTES = 20 * 2**20


def safe_rel(name: str) -> str | None:
    """A relative path that stays inside its folder, or None."""
    n = str(name).replace("\\", "/").strip().lstrip("/")
    if not n or len(n) > 240 or n.startswith("~") or ":" in n:
        return None
    parts = [p for p in n.split("/") if p not in ("", ".")]
    if not parts or any(p == ".." or p.startswith(".git") for p in parts):
        return None
    return "/".join(parts)


def save_project(project: str, files: list, root: str = ROOT) -> dict:
    """Write generated files into <drive>\\OFFLINE AI\\projects\\<project>\\ (never anywhere else)."""
    name = re.sub(r"[^\w.-]", "-", str(project or "")).strip(".-")[:64]
    if not name:
        return {"ok": False, "error": "project name needed"}
    base = os.path.realpath(os.path.join(root, "projects", name))
    written, total = [], 0
    for f in files if isinstance(files, list) else []:
        rel = safe_rel(f.get("name", "")) if isinstance(f, dict) else None
        content = f.get("content") if isinstance(f, dict) else None
        if not rel or not isinstance(content, str):
            continue
        total += len(content.encode("utf-8"))
        if total > PROJECTS_MAX_BYTES:
            return {"ok": False, "error": "too big (20 MB max per save)", "written": written}
        dest = os.path.realpath(os.path.join(base, rel))
        if not dest.startswith(base + os.sep):
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        with open(dest, "w", encoding="utf-8", newline="") as out:
            out.write(content)
        written.append(rel)
    return {"ok": bool(written), "folder": os.path.join("OFFLINE AI", "projects", name), "written": written}


GALLERY_MAX = 500


def gallery_path() -> str:
    os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
    return os.path.join(HERE, "logs", "gallery.json")


def gallery_load() -> list:
    try:
        with open(gallery_path(), encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def gallery_update(add: list | None = None, remove: list | None = None, clear: bool = False) -> list:
    """Shared creations gallery kept on the drive, so every device sees the same images."""
    items = [] if clear else gallery_load()
    if remove:
        gone = {str(r) for r in remove}
        items = [i for i in items if str(i.get("id")) not in gone]
    for it in add or []:
        if isinstance(it, dict) and it.get("id") and not any(i.get("id") == it["id"] for i in items):
            items.insert(0, {k: it[k] for k in ("id", "kind", "prompt", "url", "img", "seed", "createdAt", "opts") if k in it})
    items = items[:GALLERY_MAX]
    tmp = gallery_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items, f)
    os.replace(tmp, gallery_path())
    return items


# ── ComfyUI live progress (so the studio shows real steps, locally and remotely) ──
COMFY_PROGRESS: dict[str, dict] = {}
_progress_lock = threading.Lock()


def comfy_error_text(d: dict) -> str:
    msg = str(d.get("exception_message") or "").strip()
    if re.search(r"not enough memory|DefaultCPUAllocator|alloc_cpu", msg, re.I):
        return "The Pocket 4 ran out of memory (RAM). Close other programs on it, then try again."
    if re.search(r"out of memory|OutOfMemory", msg, re.I):
        return "The GPU ran out of memory. Use the 8-bit Flux or Z-Image Turbo, a smaller size, or batch 1."
    if COMFY_SICK.search(msg):
        return "The image engine got stuck and is restarting itself. Try again in 2 minutes."
    if re.search(r"not in list|No such file|FileNotFound", msg, re.I):
        return f"A model file is missing: {msg[:200]}"
    node = d.get("node_type")
    return (f"{node}: " if node else "") + (msg or str(d.get("exception_type") or "ComfyUI reported an error"))[:300]


def apply_comfy_event(msg: dict) -> None:
    """Record one ComfyUI websocket event against its job."""
    kind, d = msg.get("type"), msg.get("data") or {}
    pid = d.get("prompt_id")
    if not pid:
        return
    with _progress_lock:
        p = COMFY_PROGRESS.setdefault(pid, {"node": None, "value": None, "max": None, "error": None, "done": False})
        p["t"] = time.time()
        if kind == "executing":
            p["node"] = d.get("node")
            p["value"] = p["max"] = None
            if d.get("node") is None:
                p["done"] = True
        elif kind == "progress":
            p["value"], p["max"] = d.get("value"), d.get("max")
            if d.get("node"):
                p["node"] = d["node"]
        elif kind == "execution_error":
            p["error"] = comfy_error_text(d)
        elif kind in ("execution_success",):
            p["done"] = True
        elif kind == "execution_interrupted":
            p["error"] = "Stopped."
        if len(COMFY_PROGRESS) > 60:
            for old in sorted(COMFY_PROGRESS, key=lambda k: COMFY_PROGRESS[k].get("t", 0))[:20]:
                COMFY_PROGRESS.pop(old, None)


def ws_read_frames(sock: socket.socket, pending: bytes = b""):
    """Yield (opcode, payload) from a websocket (server frames are not masked).
    `pending` is anything that arrived together with the handshake reply."""
    rest = [pending]

    def need(n: int) -> bytes:
        buf, rest[0] = rest[0][:n], rest[0][n:]
        while len(buf) < n:
            chunk = sock.recv(n - len(buf))
            if not chunk:
                raise ConnectionError("closed")
            buf += chunk
        return buf
    while True:
        b1, b2 = need(2)
        opcode, n = b1 & 0x0F, b2 & 0x7F
        if n == 126:
            n = int.from_bytes(need(2), "big")
        elif n == 127:
            n = int.from_bytes(need(8), "big")
        mask = need(4) if b2 & 0x80 else None
        data = need(n) if n else b""
        if mask:
            data = bytes(c ^ mask[i % 4] for i, c in enumerate(data))
        yield opcode, data


def ws_send(sock: socket.socket, opcode: int, data: bytes = b"") -> None:
    """Send one masked client frame."""
    key = os.urandom(4)
    head = bytes([0x80 | opcode])
    n = len(data)
    head += bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + n.to_bytes(2, "big")
    sock.sendall(head + key + bytes(c ^ key[i % 4] for i, c in enumerate(data)))


def comfy_watch_loop() -> None:
    """Stay connected to ComfyUI's live feed while it runs; reconnect when it restarts."""
    while True:
        if not port_open(COMFY_PORT):
            time.sleep(5)
            continue
        try:
            sock = socket.create_connection(("127.0.0.1", COMFY_PORT), timeout=10)
            key = base64.b64encode(os.urandom(16)).decode()
            sock.sendall((f"GET /ws?clientId=og-drive-watch HTTP/1.1\r\nHost: 127.0.0.1:{COMFY_PORT}\r\n"
                          f"Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                          "Sec-WebSocket-Version: 13\r\n\r\n").encode())
            head = b""
            while b"\r\n\r\n" not in head:
                chunk = sock.recv(1024)
                if not chunk:
                    raise ConnectionError("closed")
                head += chunk
            head, _, extra = head.partition(b"\r\n\r\n")
            if b" 101 " not in head.split(b"\r\n", 1)[0] + b" ":
                raise ConnectionError("no websocket")
            sock.settimeout(None)
            for opcode, data in ws_read_frames(sock, extra):
                if opcode == 1:
                    try:
                        apply_comfy_event(json.loads(data))
                    except ValueError:
                        pass
                elif opcode == 9:
                    ws_send(sock, 10, data)
                elif opcode == 8:
                    break
        except Exception:  # noqa: BLE001
            pass
        finally:
            try:
                sock.close()  # type: ignore[possibly-undefined]
            except Exception:  # noqa: BLE001
                pass
        time.sleep(3)


def live_stats() -> dict:
    """Real load right now, for the Hardware screen's gauges."""
    gpu = None
    smi = find_exe("nvidia-smi", r"C:\Windows\System32\nvidia-smi.exe")
    if smi:
        try:
            out = subprocess.run([smi, "--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu",
                                  "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=5).stdout
            gpu = parse_gpu_live(out)
        except Exception:  # noqa: BLE001
            gpu = None
    return {"gpu": gpu, "cpu_pct": cpu_pct(), "ram_pct": ram_pct(), "ram_gb": ram_gb(), "at": int(time.time())}


# Docked: bind to the RTX 5080 (CUDA:0) and keep AMD ROCm/HIP and Vulkan out of the way.
CUDA_ONLY = {"CUDA_VISIBLE_DEVICES": "0", "HIP_VISIBLE_DEVICES": "-1", "GGML_VK_VISIBLE_DEVICES": "-1"}


def shares_ai() -> bool:
    return load_config().get("share_ai_on_network", True) is not False


def home_ip() -> str | None:
    """This computer's address on the home network (nothing is sent)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as u:
            u.connect(("192.0.2.1", 9))
            ip = u.getsockname()[0]
        return ip if re.fullmatch(r"(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+", ip) else None
    except OSError:
        return None


def ollama_shared() -> bool:
    """Is Ollama reachable from the home network (not just this computer)?"""
    ip = home_ip()
    if not ip:
        return True  # no home network: nothing to share with
    try:
        with socket.create_connection((ip, OLLAMA_PORT), timeout=1):
            return True
    except OSError:
        return False


def share_ai_if_docked(tier: str) -> None:
    """Docked but Ollama only listens to this computer (started by the launcher): restart it shared."""
    if tier == "ultra" and shares_ai() and port_open(OLLAMA_PORT) and not ollama_shared():
        log("Sharing the RTX 5080's AI on the home network (OG BOT's signal desk uses it when it's free)")
        restart_ollama(tier)
        start_engines(tier)


def ollama_env(tier: str, smooth: bool = False) -> dict:
    """Ollama settings per tier. Ultra: big context, quantised KV cache, one 14B model at a time."""
    env = {
        "OLLAMA_HOST": f"127.0.0.1:{OLLAMA_PORT}",
        "OLLAMA_ORIGINS": "*",
        "OLLAMA_KEEP_ALIVE": "24h",
        "OLLAMA_NUM_PARALLEL": "1",
        "OLLAMA_MAX_LOADED_MODELS": "1",
    }
    if tier == "ultra" and shares_ai():
        # Docked: other apps on the home network (OG BOT's signal desk finds it there or over
        # Tailscale) can use the RTX 5080 too. Off with "share_ai_on_network": false.
        env["OLLAMA_HOST"] = f"0.0.0.0:{OLLAMA_PORT}"
    if tier == "ultra":
        # Beast mode: 32k context (14B q4 ~9 GB + q8 KV ~3 GB fits the 16 GB RTX 5080), weights pinned.
        env.update({"OLLAMA_FLASH_ATTENTION": "1", "OLLAMA_KV_CACHE_TYPE": "q8_0", "OLLAMA_CONTEXT_LENGTH": "32768",
                    "OLLAMA_GPU_OVERHEAD": "268435456"})
        env.update(CUDA_ONLY)
    else:
        # Portable: the same 14B models in the 32 GB RAM (AVX-512 CPU + Radeon 890M via Vulkan).
        env.update({"OLLAMA_CONTEXT_LENGTH": "8192", "OLLAMA_IGPU_ENABLE": "1"})
    if smooth and tier != "ultra":
        # The Intel's 24 GB holds two 1.5-4B models: the signal engine's and the studio's stop pushing each other out.
        env["OLLAMA_MAX_LOADED_MODELS"] = "2"
    models = os.path.join(ROOT, "ollama", "models")
    if os.path.isdir(models):
        env["OLLAMA_MODELS"] = models
    return env


# ── 2. engines ─────────────────────────────────────────────────────────────────
def port_open(port: int) -> bool:
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def spawn(args: list[str], cwd: str | None, env: dict | None, logname: str) -> subprocess.Popen:
    os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
    out = open(os.path.join(HERE, "logs", logname), "a", encoding="utf-8")  # noqa: SIM115
    flags = 0x08000000 if IS_WIN else 0  # CREATE_NO_WINDOW
    return subprocess.Popen(args, cwd=cwd, env={**os.environ, **(env or {})}, stdout=out,
                            stderr=subprocess.STDOUT, creationflags=flags)


POWER_PLANS = {"ultra": "SCHEME_MIN", "handheld": "SCHEME_BALANCED"}  # High performance / Balanced
# Windows' power mode slider (Best performance / Balanced). Newer laptops only keep the Balanced plan, so the High
# performance plan above does nothing there while powercfg still says it worked; this slider is what counts on them.
POWER_MODES = {"ultra": "ded574b5-45a0-4f42-8737-46345c09c238", "handheld": "00000000-0000-0000-0000-000000000000"}
HIGH_PLAN_GUID = "8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c"


def power_note() -> str:
    """Kit 1.9.25: the power plan that was active before beast mode, so it can be put back."""
    return os.path.join(os.path.dirname(forge_flag()), "power-before")


def scheme_guid(text: str) -> str | None:
    """The plan GUID in `powercfg /getactivescheme` output. Pure + tested."""
    m = re.search(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", str(text or "").lower())
    return m.group(0) if m else None


def set_power(tier: str, run=subprocess.run, win: bool = IS_WIN, note: str | None = None) -> str | None:
    """Beast mode docked; otherwise the plan that was active before beast mode (Balanced when unknown).
    No admin needed. Says what really happened. Tested."""
    if not win:
        return None
    which = "ultra" if tier == "ultra" else "handheld"
    note = note or power_note()

    def cfg(*args: str):
        return run(["powercfg", *args], capture_output=True, text=True, timeout=10, creationflags=0x08000000)
    try:
        before = None
        if which == "ultra" and not os.path.exists(note):
            before = scheme_guid(cfg("/getactivescheme").stdout)
            if before and before != HIGH_PLAN_GUID:
                os.makedirs(os.path.dirname(note), exist_ok=True)
                with open(note, "w", encoding="utf-8") as f:
                    f.write(before)
        saved = None
        if which == "handheld":
            try:
                with open(note, encoding="utf-8") as f:
                    saved = scheme_guid(f.read())
            except OSError:
                saved = None
        cfg("/setactive", saved or POWER_PLANS[which])
        if saved:
            try:
                os.remove(note)
            except OSError:
                pass
        plan = HIGH_PLAN_GUID in str(cfg("/getactivescheme").stdout or "").lower()
        mode = cfg("/overlaysetactive", POWER_MODES[which]).returncode == 0
        if which == "handheld":
            msg = "Power plan put back as it was before beast mode" if saved else "Power back to Balanced"
        elif plan or mode:
            msg = "Beast mode ON: " + ("High performance power plan" if plan else "Best performance power mode")
        else:
            msg = "Beast mode ON, but Windows kept its own power plan"
    except Exception as e:  # noqa: BLE001
        msg = f"Couldn't change the power plan: {e}"
    log(msg)
    return msg


# ── stay awake while there's work (kit 1.9.11): a sleeping laptop used to cut off long downloads and renders ──
def awake_wanted(machine: str, forge_off: bool, busy: bool) -> bool:
    """The Intel is the always-on PC; the others stay awake only while the AI is working. Pure + tested."""
    return not forge_off and (machine == "intel" or busy)


def ai_busy() -> bool:
    now = time.time()
    if now - max(last_use["ollama"], last_use["comfy"]) < 600:
        return True
    desk = _print["desk"]
    if desk and desk.busy() or _media["it"] and _media["it"].busy():
        return True
    if (state.get("move_home") or {}).get("stage") not in (None, "failed", "waiting"):
        return True
    if state["tier"] != "ultra" or not port_open(COMFY_PORT):
        return False
    return comfy_working()


def awake_loop() -> None:
    """Ask Windows not to sleep by itself (the screen may still turn off). One thread, because Windows ties the
    request to the thread that made it. Closing the lid or choosing Sleep still works."""
    if not IS_WIN:
        return
    was = None
    while True:
        try:
            want = awake_wanted(lan_me(), forge_is_off(), ai_busy())
            if want != was:
                ctypes.windll.kernel32.SetThreadExecutionState(ctypes.c_uint(0x80000001 if want else 0x80000000))
                was = want
        except Exception as e:  # noqa: BLE001
            log(f"Stay-awake skipped: {e}")
        time.sleep(30)


# ── is the running Ollama using our settings? (kit 1.9.11) ──
# The kit's Ollama outlives the drive server, and one started by something else (its own app, an older kit) kept its
# own settings for good: "already running (restart it to apply the tier settings)". The kit now notes what it started.
def ollama_sig(env: dict) -> str:
    return hashlib.sha256(json.dumps(env, sort_keys=True).encode()).hexdigest()[:16]


def ollama_note() -> str:
    return os.path.join(HERE, "logs", "ollama-started.json")


def ollama_settings_ok(sig: str, alive=None) -> bool:
    """Is the Ollama we started, with exactly these settings, still the one running? Tested."""
    try:
        with open(ollama_note(), encoding="utf-8") as f:
            d = json.load(f)
        return d["sig"] == sig and (alive or pid_is)(int(d["pid"]), "ollama")
    except Exception:  # noqa: BLE001
        return False


_ollama_fixed: set = set()  # settings already applied by a restart, so it's tried once and never loops


def ollama_pid() -> int | None:
    """The Ollama this server started itself (saved by start_engines), if any."""
    try:
        with open(ollama_note(), encoding="utf-8") as f:
            pid = int(json.load(f).get("pid") or 0)
        return pid if pid > 0 else None
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def kit_ollama_test(root: str, pid: int | None) -> str:
    """PowerShell test (inside Where-Object) for the kit's own Ollama, found positively (kit 1.9.28, audit of FORGE OFF):
    started from the kit's folder, or the copy this server started (and the runners it started). Never the OG SIGNAL
    ENGINE's (Local-AI), never the Ollama app or any other copy on the computer. Pure + tested."""
    r = (root.rstrip("\\/") + "\\").replace("'", "''")  # the folder itself, never a sibling such as "OG BOT2"
    mine = f" -or $_.ProcessId -eq {int(pid)} -or $_.ParentProcessId -eq {int(pid)}" if pid else ""
    return ("$_.Name -like 'ollama*' -and -not ($_.ExecutablePath -and $_.ExecutablePath.Contains('Local-AI')) -and "
            f"(($_.ExecutablePath -and $_.ExecutablePath.StartsWith('{r}', [StringComparison]::OrdinalIgnoreCase)){mine})")


def restart_ollama(tier: str) -> None:
    """The dock changed or FORGE OFF: stop the kit's Ollama (start_engines starts it again with the new settings).
    Only the kit's own Ollama (kit_ollama_test): the OG SIGNAL ENGINE's and any other Ollama on the computer keep running."""
    if IS_WIN:
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        f"Get-CimInstance Win32_Process | Where-Object {{ {kit_ollama_test(ROOT, ollama_pid())} }} | "
                        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=30, creationflags=0x08000000)
        if not kit_owns_ollama_port():
            return  # nothing of ours on the port (another Ollama may keep it): don't wait for it to close
    for _ in range(20):
        if not port_open(OLLAMA_PORT):
            break
        time.sleep(0.5)


def start_engines(tier: str) -> None:
    if forge_is_off():
        return  # Forge OFF (game mode): nothing starts until FORGE ON
    env = ollama_env(tier, bool(state["hardware"].get("smooth")))
    sig = ollama_sig(env)
    if port_open(OLLAMA_PORT) and not ollama_settings_ok(sig) and sig not in _ollama_fixed:
        _ollama_fixed.add(sig)
        log("Ollama is running with other settings: restarting it with this computer's")
        restart_ollama(tier)
    if port_open(OLLAMA_PORT):
        log("Ollama already running")
    else:
        exe = find_exe(os.path.join(ROOT, "ollama", "bin", "ollama.exe"), "ollama") or find_exe(
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe"), "ollama")
        if exe:
            p = spawn([exe, "serve"], None, env, "ollama.log")
            try:
                with open(ollama_note(), "w", encoding="utf-8") as f:
                    json.dump({"sig": sig, "pid": p.pid}, f)
            except OSError:
                pass
            log(f"Started Ollama ({tier} settings)")
        else:
            log("Ollama not found in OFFLINE AI\\ollama\\bin or PATH")
    if port_open(COMFY_PORT):
        return
    if tier != "ultra":
        log("Portable mode: ComfyUI (heavy video/image rendering) waits for the RTX 5080 dock")
        return
    # Beast mode: keep the models in the RTX 5080's VRAM between renders.
    # No --highvram: it pins every model on the card, and Z-Image (12 GB) or Flux plus its text encoder
    # (8 GB) don't both fit in 16 GB, so the model streamed over the dock cable every step (very slow).
    # ComfyUI's default moves the encoder off the card once the prompt is read.
    comfy_keep["stage"] = ""  # a fresh one holds no models yet (make_room)
    args = ["--listen", "127.0.0.1", "--port", str(COMFY_PORT), "--enable-cors-header", "*", *steady_args()]
    portable = os.path.join(ROOT, "ComfyUI_windows_portable")
    if os.path.exists(os.path.join(portable, "python_embeded", "python.exe")):
        spawn([os.path.join(portable, "python_embeded", "python.exe"), "-s", os.path.join("ComfyUI", "main.py"),
               "--windows-standalone-build", *args], portable, CUDA_ONLY, "comfyui.log")
        comfy_keep["started_at"] = time.time()
        log("Started ComfyUI (portable)")
    elif os.path.exists(os.path.join(ROOT, "ComfyUI", "main.py")):
        spawn([sys.executable, "main.py", *args], os.path.join(ROOT, "ComfyUI"), CUDA_ONLY, "comfyui.log")
        comfy_keep["started_at"] = time.time()
        log("Started ComfyUI")


# ── GPU handoff: the 16 GB RTX 5080 holds one big job at a time ────────────────
# The warm 14B chat model takes ~12 GB. Image models need most of the card, so a render
# starting next to it crawls ("Starting on the GPU" for minutes) or crashes ComfyUI.
def gpu_handoff(owner: str | None, port: int, method: str, target: str) -> str | None:
    """What to free before this request reaches an engine on the docked GPU. Pure + tested."""
    if method != "POST":
        return None
    if port == COMFY_PORT and target.startswith("/prompt"):
        # A render is starting: unload the chat model. Always checked (kit 1.9.11), even when the last job was a render
        # too: OG BOT's signal desk loads models straight into Ollama, and that used to leave the card shared.
        return "free_ollama"
    if port == OLLAMA_PORT and target.startswith(("/api/chat", "/api/generate")) and owner == "comfy":
        return "free_comfy"  # chat after a render: let ComfyUI drop its models (only when idle)
    return None


def ollama_loaded() -> list[str]:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/ps", timeout=3) as r:
            return [m.get("name") or m.get("model") for m in json.load(r).get("models", [])
                    if m.get("name") or m.get("model")]
    except Exception:  # noqa: BLE001
        return []


def kit_owns_ollama_port(run=subprocess.run, win: bool = IS_WIN) -> bool | None:
    """Is the Ollama answering on OLLAMA_PORT the kit's own (kit_ollama_test)? None: nothing listens, or not Windows
    (can't tell). Kit 1.9.28: FORGE OFF only unloads models from an Ollama the kit owns. Tested."""
    if not win:
        return None
    test = kit_ollama_test(ROOT, ollama_pid())
    try:
        p = run(["powershell", "-NoProfile", "-Command",
                 f"$c = Get-NetTCPConnection -LocalPort {OLLAMA_PORT} -State Listen -ErrorAction SilentlyContinue | "
                 "Select-Object -First 1; if ($c) { 'listen'; Get-CimInstance Win32_Process -Filter "
                 f"\"ProcessId=$($c.OwningProcess)\" | Where-Object {{ {test} }} | ForEach-Object {{ 'kit' }} }}"],
                capture_output=True, text=True, timeout=20, creationflags=0x08000000)
        out = str(p.stdout or "").split()
    except Exception:  # noqa: BLE001
        return None
    if "listen" not in out:
        return None
    return "kit" in out


ENGINE_SHARE_FRESH_S = 600  # the signal engine writes its status every 30 s; older than this, it isn't running


def engine_seen(live: dict | None) -> float | None:
    """When the OG SIGNAL ENGINE last wrote its status (seconds since 1970), or None. Pure + tested."""
    at = live.get("at") if isinstance(live, dict) else None
    try:
        import datetime
        seen = datetime.datetime.fromisoformat(str(at).replace("Z", "+00:00")).timestamp() if isinstance(at, str) else float(at)
    except (TypeError, ValueError):
        return None
    return seen / 1000 if seen > 1e12 else seen  # milliseconds


def engine_shared_model(live: dict | None, now: float | None = None) -> str | None:
    """The model the OG SIGNAL ENGINE is using from the Forge's own Ollama (its status says ai.source "forge", seen in
    the last 10 minutes), else None. FORGE OFF keeps that Ollama and model running for it. Pure + tested."""
    if not isinstance(live, dict):
        return None
    ai = live.get("ai")
    if not isinstance(ai, dict) or ai.get("source") != "forge" or not ai.get("model"):
        return None
    seen = engine_seen(live)
    return str(ai["model"]) if seen is not None and (now or time.time()) - seen <= ENGINE_SHARE_FRESH_S else None


def free_ollama_vram(why: str = "the render", keep: tuple[str, ...] = ()) -> list[str]:
    """Unload Ollama's models from the GPU (they reload by themselves on the next chat). `keep`: models left loaded."""
    plain = lambda n: str(n).removesuffix(":latest")  # noqa: E731
    kept = {plain(k) for k in keep}
    names = [n for n in ollama_loaded() if plain(n) not in kept]
    for name in names:
        try:
            req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/generate", method="POST",
                                         data=json.dumps({"model": name, "keep_alive": 0}).encode(),
                                         headers={"Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as r:
                r.read()
        except Exception:  # noqa: BLE001
            pass
    if names:
        log(f"Unloaded {', '.join(names)} for {why}")
    return names


def comfy_idle() -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{COMFY_PORT}/queue", timeout=3) as r:
            q = json.load(r)
        return not q.get("queue_running") and not q.get("queue_pending")
    except Exception:  # noqa: BLE001
        return False


def comfy_working() -> bool:
    """A render is running or waiting. False when ComfyUI is off or doesn't answer."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{COMFY_PORT}/queue", timeout=3) as r:
            q = json.load(r)
        return bool(q.get("queue_running") or q.get("queue_pending"))
    except Exception:  # noqa: BLE001
        return False


def free_comfy_vram(why: str = "chat") -> bool:
    """ComfyUI is idle: ask it to drop its models so the chat model (or the next step) gets the whole GPU."""
    if not port_open(COMFY_PORT) or not comfy_idle():
        return False
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{COMFY_PORT}/free", method="POST",
                                     data=json.dumps({"unload_models": True, "free_memory": True}).encode(),
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=15) as r:
            r.read()
        log(f"Freed the RTX 5080 for {why} (image models unloaded; the next render reloads them)")
        comfy_keep["stage"] = ""
        return True
    except Exception:  # noqa: BLE001
        return False


# ── one big job at a time, with room to work (kit 1.9.58) ──
# The owner, 2026-12-26: a print stopped on "DefaultCPUAllocator: not enough memory" ("fix the error ... use a queue system.
# Also optimise [use] of my vram"). The Pocket has 24 GB of RAM: the chat model (13 GB), the photo editor (16 GB) and the shape models
# don't fit in it together. So nothing else is loaded while a print or film runs, and each kind of step starts with the last one's models gone.
def long_job() -> bool:
    """A 3D print or a film has the card. Only looks at a print desk that's already loaded."""
    desk = _print["desk"]
    line = getattr(desk, "line", None)
    return bool(state["tier"] == "ultra" and line and line.now is not None)


def comfy_stats() -> dict:
    """What ComfyUI says about itself: free memory in GB and whether it runs the steady way. {} when it doesn't answer."""
    try:
        d = comfy_call("/system_stats")
        s, dev = d.get("system") or {}, (d.get("devices") or [{}])[0]
        return {"ram_free_gb": round(float(s.get("ram_free") or 0) / 2**30, 1), "vram_free_gb": round(float(dev.get("vram_free") or 0) / 2**30, 1),
                "steady_now": STEADY_FLAG in [str(a) for a in s.get("argv") or []]}
    except Exception:  # noqa: BLE001
        return {}


def drop_comfy_models(why: str) -> None:
    """Have ComfyUI let go of everything and wait until it has: it does so a moment after answering."""
    if not free_comfy_vram(why):
        return
    time.sleep(2)
    before = -1.0
    for _ in range(10):
        s = comfy_stats()
        free = s.get("ram_free_gb", 0.0) + s.get("vram_free_gb", 0.0)
        if free <= before + 0.2:
            return
        before = free
        time.sleep(1)


def make_room(stage: str, empty: bool = False) -> None:
    """Before each step of a print or film: the chat model goes, and so do the last kind of step's models. Steps of the same kind
    keep theirs, so three tries at a shape load them once. `empty`: everything goes, after a step ran out of memory."""
    if state["tier"] != "ultra" or forge_is_off():
        return
    held = comfy_keep.get("stage", "?")
    before_engine(COMFY_PORT, "POST", "/prompt")
    note_use(COMFY_PORT)
    if comfy_stats().get("steady_now") and not steady_args() and comfy_idle():
        if fix_comfy(time.time(), "memory"):  # the steady way keeps whole models in RAM: back to the normal, lighter way
            held = ""
    if empty or held not in ("", stage):
        drop_comfy_models("the next step")
    comfy_keep["stage"] = stage


def chat_waits(body: bytes | None, now_busy: bool | None = None) -> tuple[int, dict] | None:
    """The answer to an AI call that would load a big model beside a running print or film, or None to let it through.
    503: the studio asks the other computer instead. 423: only this computer has the model that sees, so the studio waits. Tested."""
    if not (long_job() if now_busy is None else now_busy):
        return None
    try:
        d = json.loads(body or b"{}")
        name = str(d.get("model") or "")
    except (ValueError, AttributeError):
        return None
    size = FITS_LIKE_B.get(name) or model_size_b(name)
    on_processor = (d.get("options") or {}).get("num_gpu") == 0
    if not name or d.get("keep_alive") == 0 or name in SMOOTH or (size and size <= (8 if on_processor else SMOOTH_MAX_B)):
        return None
    if name in SEES:
        return 423, {"error": "The RTX 5080 is making something else. This starts when it's finished."}
    return 503, {"error": "The RTX 5080 is making a 3D print or a video, so the big chat models wait until it's finished. Pick a small model, or try again then."}


# ── Models switch on and off: idle ones are unloaded to free RAM / VRAM ───────────
IDLE_UNLOAD_MIN = 15  # og-drive.json "idle_unload_min" overrides; 0 = never
IDLE_UNLOAD_DOCKED_MIN = 60  # docked, the chat model has the card to itself: keep it ready for an hour
last_use: dict = {"ollama": 0.0, "comfy": 0.0, "comfy_freed": True}


def real_use(port: int, method: str, target: str) -> bool:
    """Is this request work for the AI? An open studio also asks every 15 s whether the engines are there; that used to
    count, so idle models were never unloaded and "wait until the AI is free" never ended (fixed in 1.9.18). Tested."""
    if method != "POST":
        return False
    return port == COMFY_PORT or target.startswith(("/api/chat", "/api/generate", "/api/embed", "/api/pull", "/v1/"))


def note_use(port: int) -> None:
    if port == OLLAMA_PORT:
        last_use["ollama"] = time.time()
    elif port == COMFY_PORT:
        last_use["comfy"], last_use["comfy_freed"] = time.time(), False


def idle_due(now: float, last: float, minutes: float) -> bool:
    """Has an engine sat unused long enough to unload it? Pure + tested."""
    return minutes > 0 and now - last >= minutes * 60


def idle_minutes(cfg: dict, tier: str) -> float:
    """How long an unused model stays loaded. Pure + tested."""
    default = IDLE_UNLOAD_DOCKED_MIN if tier == "ultra" else IDLE_UNLOAD_MIN
    return float(cfg.get("idle_unload_min", default) or 0)


# ── which graphics card is free (kit 1.9.20) ──
# The owner, 2026-12-22: "use the 5080 for all analysts when free". OG BOT's signal engine asks the card straight, not
# through this server, so it can't see a render, a chat or game mode. It reads this file instead; other PCs on the
# home Wi-Fi hear it in the hello (beacon_body). Only addresses and free/busy, nothing private.
CARDS_FILE = os.path.join(os.environ.get("ProgramData") or os.path.join(os.environ.get("SystemDrive", "C:") + os.sep, "ProgramData"), "OG-BOT", "gpu.json")
CARD_QUIET_S = 180  # this long after the owner's last chat the card is free again
CARD_WHY = ("in game mode", "rendering", "being used by the studio")


def card_state(now: float | None = None) -> str | None:
    """"" when the RTX 5080 is free, else what it's doing; None when it isn't docked here. Tested."""
    if state["tier"] != "ultra":
        return None
    if forge_is_off():
        return CARD_WHY[0]
    now = now or time.time()
    desk = _print["desk"]
    if comfy_working() or (desk and desk.busy()):
        state["rendered_at"] = now
    if now - max(state.get("rendered_at", 0.0), last_use["comfy"]) < CARD_QUIET_S:
        return CARD_WHY[1]  # and a few minutes after it, for the next try
    if now - last_use["ollama"] < CARD_QUIET_S:
        return CARD_WHY[2]
    if state.get("gpu_owner") == "comfy" and free_comfy_vram():
        state["gpu_owner"], last_use["comfy_freed"] = "ollama", True  # room for the 14B; the next render loads its own again
    return ""


def cards_now(mine: str | None, peers: list[dict]) -> list[dict]:
    """This PC's card first, then the home network's. Pure + tested."""
    out = [] if mine is None else [{"ip": "127.0.0.1", "free": not mine, "why": mine}]
    return out + [{"ip": p["ip"], "free": not p["card"], "why": p["card"]} for p in peers if p.get("card") is not None]


def cards_loop() -> None:
    while True:
        try:
            state["card"] = card_state()
            os.makedirs(os.path.dirname(CARDS_FILE), exist_ok=True)
            with open(CARDS_FILE + ".part", "w", encoding="utf-8") as f:
                json.dump({"at": int(time.time()), "cards": cards_now(state["card"], lan_live())}, f)
            os.replace(CARDS_FILE + ".part", CARDS_FILE)
        except Exception as e:  # noqa: BLE001
            if not state.get("card_note"):
                log(f"The signal engine can't be told when the card is free: {e}")
            state["card_note"] = f"{type(e).__name__}"
        time.sleep(5)


def ollama_last_used(now: float) -> float:
    """When a loaded model last answered anyone, the signal engine included: it expires OLLAMA_KEEP_ALIVE (24 h) after
    its last answer. 0 when unknown. Without this the model was unloaded and loaded again all day. Tested."""
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/ps", timeout=5) as r:
            ends = [str(m.get("expires_at", "")) for m in json.load(r).get("models", [])]
        import datetime
        at = max(datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", e).replace("Z", "+00:00")).timestamp() for e in ends) - 86400
        return at if 0 <= now - at < 86400 else 0.0
    except Exception:  # noqa: BLE001
        return 0.0


def idle_loop(cfg: dict) -> None:
    """Every minute: unload the chat model and the image models once they've sat unused for a while.
    They load again by themselves on the next chat or render."""
    while True:
        time.sleep(60)
        now = time.time()
        minutes = idle_minutes(cfg, state["tier"])
        try:
            if (idle_due(now, last_use["ollama"], minutes) and ollama_loaded()
                    and (forge_is_off() or idle_due(now, ollama_last_used(now), minutes))):
                free_ollama_vram(f"memory (unused for {int(minutes)} min)")
            if (not last_use["comfy_freed"] and idle_due(now, last_use["comfy"], minutes)
                    and free_comfy_vram()):
                last_use["comfy_freed"] = True
        except Exception as e:  # noqa: BLE001
            log(f"Idle unload skipped: {e}")


def prepare_engine(kind: str) -> dict:
    """The studio opened a screen: switch the GPU/RAM over before the first request arrives.
    image -> unload the chat model (docked); chat -> drop idle image models and load the chat model."""
    if forge_is_off():
        return {"ok": False, "forge_off": True}
    if kind == "image":
        note_use(COMFY_PORT)
        if state["tier"] == "ultra":
            free_ollama_vram("images")
            state["gpu_owner"] = "comfy"
        return {"ok": True, "for": "image"}
    if kind == "chat":
        if long_job():
            return {"ok": True, "for": "chat", "busy": True}  # a print or film keeps the card
        note_use(OLLAMA_PORT)
        if state["tier"] == "ultra" and free_comfy_vram():
            last_use["comfy_freed"] = True
            state["gpu_owner"] = "ollama"
        if not ollama_loaded():
            threading.Thread(target=warm_up, args=(10,), daemon=True).start()
        return {"ok": True, "for": "chat"}
    return {"ok": False, "error": "for must be image or chat"}


def before_engine(port: int, method: str, target: str) -> None:
    if state["tier"] != "ultra":
        return
    action = gpu_handoff(state.get("gpu_owner"), port, method, target)
    if action == "free_ollama":
        free_ollama_vram()
        state["gpu_owner"], comfy_keep["stage"] = "comfy", "studio"
    elif action == "free_comfy" and not long_job() and free_comfy_vram():
        state["gpu_owner"] = "ollama"


# ── ComfyUI keeper: restart it when it stops (a crash used to leave it off until a reboot) ──
COMFY_START_GRACE = 150  # seconds ComfyUI may take to open its port after starting
COMFY_MAX_RESTARTS = 3   # in 10 minutes; then it waits and shows the error instead of looping


def comfy_keeper_step(now: float, tier: str, is_open: bool, keep: dict) -> str | None:
    """'start' when ComfyUI should be (re)started now, else None. Pure + tested."""
    if tier != "ultra" or is_open:
        return None
    started = keep.get("started_at")
    if started and now - started < COMFY_START_GRACE:
        return None  # still starting
    if len([t for t in keep.get("restarts", []) if now - t < 600]) >= COMFY_MAX_RESTARTS:
        return None  # keeps crashing: leave it off and report the error
    return "start"


def comfy_state(now: float | None = None) -> str:
    now = now or time.time()
    if port_open(COMFY_PORT):
        return "running"
    if state["tier"] != "ultra":
        return "needs_dock"
    if not comfy_installed():
        return "not_installed"
    started = comfy_keep.get("started_at")
    if started and now - started < COMFY_START_GRACE:
        return "starting"
    if len([t for t in comfy_keep["restarts"] if now - t < 600]) >= COMFY_MAX_RESTARTS:
        return "crashed"
    return "stopped"


def comfy_last_error(path: str | None = None) -> str:
    """The last error line in ComfyUI's log, for the studio to show when it won't stay up."""
    path = path or os.path.join(HERE, "logs", "comfyui.log")
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 20000))
            lines = f.read().decode("utf-8", "replace").splitlines()
    except OSError:
        return ""
    for line in reversed(lines):
        if re.search(r"error|out of memory|exception|traceback", line, re.I):
            return line.strip()[:300]
    return ""


def comfy_installed() -> bool:
    return os.path.exists(os.path.join(ROOT, "ComfyUI_windows_portable", "python_embeded", "python.exe")) or \
        os.path.exists(os.path.join(ROOT, "ComfyUI", "main.py"))


# Kit 1.9.57 (the owner, 2026-12-26, two prints: "VBAR allocation failed"). ComfyUI's dynamic VRAM sets aside addresses on the
# card for every model it loads. On Windows the driver can start refusing that, and from then on EVERY job fails until ComfyUI
# is restarted (Comfy-Org/ComfyUI#16225, open). Its older way of loading models doesn't need it: `--disable-dynamic-vram`.
# Kit 1.9.58: that older way keeps whole models in RAM, and a print then ran out of it. So a stuck engine gets a plain restart first,
# and the steady way only when it gets stuck again within a day, for a day.
COMFY_SICK = re.compile(r"VBAR allocation failed|Could not rese\w* Virtual Address|Fault failed: \d", re.I)
STEADY_FLAG = "--disable-dynamic-vram"
STEADY_S = 86400         # after a day a fresh start goes the normal way again; it switches back by itself if that fails
COMFY_FIXES_MAX = 3      # in an hour: then leave it alone and show the error
_comfy_fix_lock = threading.Lock()


def comfy_log_sick(text: str) -> bool:
    """Did the running ComfyUI (the log after its last start) lose its hold on the card's memory? Pure + tested."""
    return bool(COMFY_SICK.search(text.rsplit("To see the GUI go to", 1)[-1]))


def comfy_sick() -> bool:
    try:
        with open(os.path.join(HERE, "logs", "comfyui.log"), "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 200_000))
            return comfy_log_sick(f.read().decode("utf-8", "replace"))
    except OSError:
        return False


def steady_file() -> str:
    return os.path.join(HERE, "logs", "comfy-steady")


def steady_note() -> tuple[str, float]:
    """Why ComfyUI was last restarted ("stuck", "steady" or "normal") and when. A note from kit 1.9.57 (only a time) counts as none."""
    try:
        with open(steady_file(), encoding="utf-8") as f:
            kind, at = f.read().split()
        return kind, float(at)
    except (OSError, ValueError):
        return "", 0.0


def next_start(why: str, note: tuple[str, float], now: float) -> str:
    """How ComfyUI should start after a restart. Out of memory: the normal, lighter way. Stuck: a plain restart the first time,
    the steady way when it was stuck less than a day ago too. Pure + tested."""
    if why != "stuck":
        return "normal"
    return "steady" if note[0] in ("stuck", "steady") and now - note[1] < STEADY_S else "stuck"


def steady_args() -> list[str]:
    """The extra start setting while the steady way is on, and only if this ComfyUI knows it (an unknown one stops it starting)."""
    kind, at = steady_note()
    if kind != "steady" or time.time() - at > STEADY_S:
        return []
    for base in (os.path.join(ROOT, "ComfyUI_windows_portable", "ComfyUI"), os.path.join(ROOT, "ComfyUI")):
        try:
            with open(os.path.join(base, "comfy", "cli_args.py"), encoding="utf-8") as f:
                return [STEADY_FLAG] if f'"{STEADY_FLAG}"' in f.read() else []
        except OSError:
            continue
    return []


def fix_comfy(since: float | None = None, why: str = "stuck", wait_s: float = 240) -> bool:
    """Restart ComfyUI (next_start says how) and wait until it answers. True when it's ready for the job again. `since`: when the
    caller's job failed; a restart after that already fixed it. Never cuts off a render that's still going."""
    since = since or time.time()
    with _comfy_fix_lock:
        if forge_is_off() or state["tier"] != "ultra" or not comfy_installed():
            return False
        if comfy_keep.get("fixed_at", 0) <= since:
            now = time.time()
            comfy_keep["fixes"] = [t for t in comfy_keep.get("fixes", []) if now - t < 3600]
            if len(comfy_keep["fixes"]) >= COMFY_FIXES_MAX:
                return False
            while port_open(COMFY_PORT) and comfy_working():
                if time.time() - now > wait_s:
                    return False
                time.sleep(2)
            comfy_keep["fixes"].append(now)
            how = next_start(why, steady_note(), now)
            log(f"Restarting ComfyUI ({'it lost its hold on the card' if why == 'stuck' else 'to free its memory'}, {how})")
            os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
            with open(steady_file(), "w", encoding="utf-8") as f:
                f.write(f"{how} {int(now)}")
            comfy_keep["started_at"] = time.time()            # the keeper leaves it alone while this runs
            stop_comfy()
            for _ in range(40):
                if not port_open(COMFY_PORT):
                    break
                time.sleep(0.5)
            else:
                return False
            state["gpu_owner"] = None
            free_ollama_vram("the image engine")
            start_engines(state["tier"])
            comfy_keep["fixed_at"] = time.time()
        end = time.time() + wait_s
        while time.time() < end:
            if port_open(COMFY_PORT) and comfy_idle():
                return True
            time.sleep(2)
        return False


def comfy_keeper_tick() -> None:
    now = time.time()
    if not comfy_installed() or forge_is_off():
        return
    if state["tier"] == "ultra" and port_open(COMFY_PORT) and not _comfy_fix_lock.locked() and comfy_sick():
        # Seen on two looks 10 s apart or more, so a job that just failed can read why before the restart clears it.
        first = comfy_keep.setdefault("sick_at", now)
        if now - first >= 10:
            comfy_keep["sick_at"] = now
            fix_comfy(now)
        return
    comfy_keep.pop("sick_at", None)
    if comfy_keeper_step(now, state["tier"], port_open(COMFY_PORT), comfy_keep) == "start":
        if comfy_keep.get("started_at"):
            log(f"ComfyUI stopped: restarting it. {comfy_last_error()}".strip())
        comfy_keep["restarts"] = [t for t in comfy_keep["restarts"] if now - t < 600] + [now]
        state["gpu_owner"] = None
        start_engines(state["tier"])


# ── OG BOT's trading apps on this PC (the owner, 2026-12-16: "ogbot signals can always be online through
# the connection to Intel too. If copy bot turns off let it remote turn on through this route") ──
# The OG SIGNAL ENGINE (Windows task) and the OG SIGNAL BOT copier (og_copier.py from its starter) belong to
# the OG BOT repo; this kit only checks they run, keeps them on, and lets the D.EV turn them on remotely.
ENGINE_TASK = "OG SIGNAL ENGINE"
COPIER_LINK = os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs",
                           "Startup", "OG SIGNAL BOT.lnk")
APPS_FILE = "apps.json"
apps_keep: dict = {"misses": {"copier": 0, "engine": 0}, "starts": {"copier": [], "engine": []}}


def apps_settings() -> dict:
    try:
        with open(os.path.join(HERE, APPS_FILE), encoding="utf-8") as f:
            s = json.load(f)
        return s if isinstance(s, dict) else {}
    except (OSError, ValueError):
        return {}


def save_apps_settings(s: dict) -> None:
    try:
        with open(os.path.join(HERE, APPS_FILE), "w", encoding="utf-8") as f:
            json.dump(s, f)
    except OSError:
        pass


def starter_from_cmdline(cmd: str) -> str | None:
    """The copier's starter .bat from its window's command line (cmd /c "...\\START OG SIGNAL BOT.bat"). Pure + tested."""
    m = re.search(r'([A-Za-z]:\\[^"]*?\.bat)', cmd or "", re.I)
    return m.group(1) if m else None


def ps_json(script: str):
    if not IS_WIN:
        return None
    try:
        out = subprocess.run(["powershell", "-NoProfile", "-Command", script], capture_output=True, text=True,
                             timeout=30, creationflags=0x08000000).stdout.strip()
        return json.loads(out) if out else None
    except Exception:  # noqa: BLE001
        return None


def copier_processes() -> list[dict]:
    rows = ps_json("$p = @(Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'py*' -and $_.CommandLine "
                   "-and $_.CommandLine.Contains('og_copier') }); $p | ForEach-Object { $par = Get-CimInstance "
                   "Win32_Process -Filter \"ProcessId=$($_.ParentProcessId)\"; [pscustomobject]@{ pid = $_.ProcessId; "
                   "parent = $_.ParentProcessId; parentCmd = $par.CommandLine } } | ConvertTo-Json -Compress")
    return rows if isinstance(rows, list) else [rows] if isinstance(rows, dict) else []


def engine_task_state() -> str:
    """'running', 'ready' (installed, not running), 'blocked' (Windows shows its task to administrators only),
    'missing', or 'unknown' (not Windows)."""
    if not IS_WIN:
        return "unknown"
    try:
        out = subprocess.run(["schtasks", "/query", "/tn", ENGINE_TASK, "/fo", "csv", "/nh"], capture_output=True,
                             text=True, timeout=15, creationflags=0x08000000)
    except Exception:  # noqa: BLE001
        return "unknown"
    if out.returncode != 0:
        return "blocked" if "denied" in f"{out.stderr}{out.stdout}".lower() else "missing"
    return "running" if "running" in out.stdout.lower() else "ready"


ENGINE_FRESH_S = 180  # its status file is written every 30 s: quiet for longer than this counts as off


def engine_view(task: str, live: dict | None, now: float) -> dict:
    """Is the OG SIGNAL ENGINE installed and running? Windows' own answer when it gives one. Its task belongs to the
    system account, so Windows may refuse to say ("blocked", kit 1.9.55): then the engine's status file decides, and
    `needs_permission` says this server can't start it either. Pure + tested."""
    if task in ("running", "ready"):
        return {"installed": True, "running": task == "running", "needs_permission": False}
    seen = engine_seen(live)
    fresh = seen is not None and now - seen <= ENGINE_FRESH_S
    return {"installed": fresh or task == "blocked", "running": fresh, "needs_permission": task == "blocked"}


def apps_status() -> dict:
    s = apps_settings()
    procs = copier_processes() if IS_WIN else []
    for p in procs:  # remember how it was started, so it can be started again the same way
        bat = starter_from_cmdline(p.get("parentCmd") or "")
        if bat and bat != s.get("copier_starter"):
            s["copier_starter"] = bat
            save_apps_settings(s)
    starter = s.get("copier_starter") if s.get("copier_starter") and os.path.exists(s["copier_starter"]) else None
    copier_ok = bool(procs)
    live = engine_live()
    return {
        "supported": IS_WIN,
        "copier": {"installed": bool(copier_ok or starter or os.path.exists(COPIER_LINK)), "running": copier_ok,
                   "keep_on": s.get("copier_keep", True)},
        "engine": {**engine_view(engine_task_state(), live, time.time()),
                   "keep_on": s.get("engine_keep", True), "live": live},
    }


ENGINE_STATUS = os.path.join(os.environ.get("ProgramData") or os.path.join(os.environ.get("SystemDrive", "C:") + os.sep, "ProgramData"), "OG-SIGNAL-ENGINE", "status.json")
ENGINE_FIELDS = ("at", "version", "paused", "scan", "watch", "ai", "gpu", "host")


def engine_live(path: str = ENGINE_STATUS) -> dict | None:
    """What the OG SIGNAL ENGINE says about itself (it writes this file every 30 s, OG BOT 2026-12-17): last scan,
    trade watch, its AI seats. Only these fields pass, so nothing private ever leaves the PC. Pure-ish + tested."""
    try:
        if os.path.getsize(path) > 64_000:
            return None
        with open(path, encoding="utf-8-sig") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return None
    return {k: data[k] for k in ENGINE_FIELDS if isinstance(data, dict) and k in data}


def start_app(app: str) -> dict:
    """Turn the copier or the signal engine on (in this signed-in session, where MetaTrader 5 runs)."""
    if not IS_WIN:
        return {"ok": False, "error": "only on Windows"}
    if app == "engine":
        r = subprocess.run(["schtasks", "/run", "/tn", ENGINE_TASK], capture_output=True, text=True, timeout=30,
                           creationflags=0x08000000)
        ok = r.returncode == 0
        log("Started the OG SIGNAL ENGINE" if ok else f"Couldn't start the OG SIGNAL ENGINE: {(r.stderr or r.stdout).strip()[:160]}")
        said = (r.stderr or r.stdout).strip()[:200]
        if "denied" in said.lower():
            said = "Windows only lets an administrator start it on that PC"
        return {"ok": ok, **({} if ok else {"error": said or "Windows refused"})}
    if app == "copier":
        if copier_processes():
            return {"ok": True, "already": True}
        s = apps_settings()
        target = s.get("copier_starter") if s.get("copier_starter") and os.path.exists(s["copier_starter"]) else None
        target = target or (COPIER_LINK if os.path.exists(COPIER_LINK) else None)
        if not target:
            return {"ok": False, "error": "the copy bot's starter wasn't found on this PC"}
        subprocess.Popen(["cmd", "/c", "start", "OG SIGNAL BOT", "/min", target], cwd=os.path.dirname(target))
        log("Started the OG SIGNAL BOT copier")
        return {"ok": True}
    return {"ok": False, "error": "unknown app"}


def stop_copier() -> dict:
    """Stop the copier (and its starter window, so it doesn't start itself again). Keep-on is switched off."""
    s = apps_settings()
    s["copier_keep"] = False
    save_apps_settings(s)
    for p in copier_processes():
        for pid in (p.get("parent"), p.get("pid")):
            if pid:
                subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, timeout=15,
                               creationflags=0x08000000)
    log("Stopped the OG SIGNAL BOT copier (keep-on off)")
    return {"ok": True}


def apps_keeper_step(app: str, running: bool, installed: bool, keep_on: bool, now: float, keep: dict) -> bool:
    """True when the keeper should start this app now: off for two checks, at most 3 starts in 30 minutes. Pure + tested."""
    if running or not installed or not keep_on:
        keep["misses"][app] = 0
        return False
    keep["misses"][app] += 1
    recent = [t for t in keep["starts"][app] if now - t < 1800]
    keep["starts"][app] = recent
    if keep["misses"][app] < 2 or len(recent) >= 3:
        return False
    keep["misses"][app] = 0
    keep["starts"][app] = recent + [now]
    return True


# Kit 1.9.23 (the owner, 2026-12-22: "Give me a 1 click file on desktop to run"): OG BOT stopped taking the Intel's
# engine key on 13 December, so the engine there got no updates. This file opens the page to approve the code on, then
# runs OG BOT's own reconnect script. Engines since 17 December write ENGINE_STATUS: once that's there, it's done.
RECONNECT_BAT = "OG BOT reconnect signal engine.bat"
RECONNECT_TEXT = r"""@echo off
title OG BOT reconnect signal engine
rem Gives the signal engine on this PC a new key, once you approve the code on ogbot.co.uk.
net session >nul 2>&1
if not errorlevel 1 goto admin
start "" "https://ogbot.co.uk/admin/signals?tab=engine"
set "OGME=%~f0"
powershell -NoProfile -Command "Start-Process -FilePath $env:OGME -Verb RunAs"
if errorlevel 1 echo You need to click Yes when Windows asks. Double-click this file to try again.
if errorlevel 1 pause
exit /b
:admin
set "OGPS=%TEMP%\og-signal-engine-reconnect.ps1"
curl -fsSL -o "%OGPS%" "https://ogbot.co.uk/api/public/signal-engine?file=reconnect-setup"
if errorlevel 1 goto offline
powershell -NoProfile -ExecutionPolicy Bypass -File "%OGPS%"
if errorlevel 1 exit /b 1
(goto) 2>nul & del "%~f0"
:offline
echo.
echo  Couldn't reach ogbot.co.uk. Check the internet connection and double-click this file again.
echo.
pause
"""
reconnect_keep: dict = {"desk": "", "done_at": 0.0}


def reconnect_file(desk: str, updated: bool, now: float, keep: dict) -> str:
    """Keeps the one-click file on the desktop until the engine has updated. Tested."""
    path = os.path.join(desk, RECONNECT_BAT)
    there = os.path.exists(path)
    if updated:
        keep["done_at"] = keep["done_at"] or now
        if there and now - keep["done_at"] > 600:  # its window may still be open
            os.remove(path)
        return "engine updated"
    if not there:
        with open(path, "w", encoding="ascii", newline="\r\n") as f:
            f.write(RECONNECT_TEXT)
        log(f"Desktop: double-click '{RECONNECT_BAT}' once and click Yes")
    return "waiting for one click"


def reconnect_step() -> None:
    if machine_id(state["hardware"]) != "intel":
        return
    try:
        desk = reconnect_keep["desk"]
        if not desk:
            r = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                               capture_output=True, text=True, timeout=30, creationflags=0x08000000)
            desk = r.stdout.strip()
            if not os.path.isdir(desk):
                state["reconnect"] = "no desktop folder"
                return
            reconnect_keep["desk"] = desk
        state["reconnect"] = reconnect_file(desk, os.path.exists(ENGINE_STATUS), time.time(), reconnect_keep)
    except Exception as e:  # noqa: BLE001
        state["reconnect"] = type(e).__name__
        log(f"Reconnect file skipped: {e}")


def apps_keeper_loop() -> None:
    if not IS_WIN:
        return
    while True:
        time.sleep(60)
        reconnect_step()
        try:
            st = apps_status()
            state["apps"] = st
            for app in ("engine", "copier"):
                a = st[app]
                can = a["installed"] and not a.get("needs_permission")  # Windows would refuse the start too
                if apps_keeper_step(app, a["running"], can, a["keep_on"], time.time(), apps_keep):
                    log(f"{'OG SIGNAL ENGINE' if app == 'engine' else 'Copy bot'} was off: turning it back on")
                    start_app(app)
        except Exception as e:  # noqa: BLE001
            log(f"Apps keeper: {e}")


def comfy_keeper_loop() -> None:
    while True:
        time.sleep(15)
        try:
            comfy_keeper_tick()
        except Exception as e:  # noqa: BLE001
            log(f"ComfyUI keeper: {e}")


WARM_MODEL = "qwen2.5-coder:14b"


def pick_warm_model(installed: list[str], preferred: str = WARM_MODEL, smooth: bool = False, beast: bool = False) -> str | None:
    """The model to load into memory at start: the default coder if installed, else the best coder.
    Smooth mode (the Intel): only its own small models, never a 14B (the owner, 2026-12-22).
    Beast mode: gpt-oss:20b once it's downloaded (kit 1.9.24), so the studio's first build doesn't wait for a load."""
    norm = lambda t: t if ":" in t else f"{t}:latest"  # noqa: E731
    have = {norm(i) for i in installed}
    if smooth:
        return next((m for m in SMOOTH if norm(m) in have), None)
    for cand in ([*BEAST] if beast else []) + [preferred, "qwen2.5-coder:7b", "qwen2.5-coder:latest"]:
        if norm(cand) in have:
            return cand
    return next((i for i in installed if "coder" in i and not model_too_big(i)), None)


def warm_up(wait_s: int = 90) -> None:
    """Load the default coder into VRAM as soon as Ollama is up, so the first message doesn't wait for a load."""
    if forge_is_off():
        return
    deadline = time.time() + wait_s
    while not port_open(OLLAMA_PORT):
        if time.time() > deadline:
            return
        time.sleep(2)
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
            installed = [m["name"] for m in json.load(r).get("models", [])]
        model = pick_warm_model(installed, smooth=bool(state["hardware"].get("smooth")), beast=beast_on())
        if not model:
            return
        if state["tier"] == "ultra" and (comfy_working() or long_job()):
            return  # a render has the card (the server restarted during one): the next chat loads the model
        # Counts as use: with no use on record the idle check threw the model away again a minute after every start.
        note_use(OLLAMA_PORT)
        req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/generate", method="POST",
                                     data=json.dumps({"model": model, "keep_alive": "24h"}).encode(),
                                     headers={"Content-Type": "application/json"})
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=300) as r:
            r.read()
        log(f"Warmed up {model} in {time.time() - t0:.1f}s")
    except Exception as e:  # noqa: BLE001
        log(f"Warm-up skipped: {e}")


# ── 3. HTTP front door ─────────────────────────────────────────────────────────
def origin_allowed(origin: str | None) -> bool:
    return bool(origin and ALLOWED_ORIGINS.match(origin))


def local_host_ok(host: str | None) -> bool:
    """Kit 1.9.26 (audit OF-001): a local request must be addressed to this computer by name, so a web page
    can't reach the drive server through a look-alike address (DNS rebinding). Pure + tested."""
    return bool(re.fullmatch(r"(127\.0\.0\.1|localhost)(:\d{1,5})?", str(host or "").strip().lower()))


def local_refusal(headers) -> str | None:
    """Why a request from this computer is refused, or None. Pure + tested."""
    if not local_host_ok(headers.get("Host")):
        return "use 127.0.0.1"
    origin = headers.get("Origin")
    if origin is not None and not origin_allowed(origin):
        return "origin not allowed"  # another website open on this computer
    return None


def token_expiry(token: str) -> float | None:
    """The `exp` in a sign-in token (read only to shorten the cache; the token is checked with the server). Pure."""
    import base64
    try:
        part = token.split(".")[1]
        exp = json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))).get("exp")
        return float(exp) if exp else None
    except Exception:  # noqa: BLE001
        return None


TOKEN_CACHE_MAX = 64
BODY_MAX = 200_000_000  # a request body bigger than this is refused (chat files and AI requests are far smaller)


def read_chunked(f, limit: int):
    """A chunked request body (Transfer-Encoding: chunked), or None when it's broken or over `limit`. Pure + tested."""
    out = bytearray()
    while True:
        line = f.readline(1026)
        if not line.endswith(b"\n"):
            return None
        try:
            n = int(line.split(b";", 1)[0].strip() or b"x", 16)
        except ValueError:
            return None
        if n < 0 or len(out) + n > limit:
            return None
        if n == 0:
            while True:  # trailers, then the blank line that ends the body
                t = f.readline(8192)
                if t in (b"\r\n", b"\n", b""):
                    return bytes(out)
        data = f.read(n)
        if len(data) != n or f.readline(3) not in (b"\r\n", b"\n"):
            return None
        out += data


def is_remote(headers) -> bool:
    """Cloudflare adds these to every tunnelled request; local requests never have them."""
    return bool(headers.get("Cf-Connecting-Ip") or headers.get("Cf-Ray"))


def verify_token(token: str, cfg: dict) -> str | None:
    """Return the email for a valid Supabase access token of an allowed D.EV account."""
    now = time.time()
    hit = _token_cache.get(token)
    if hit and hit[1] > now:
        return hit[0]
    req = urllib.request.Request(f"{cfg['supabase_url']}/auth/v1/user",
                                 headers={"apikey": cfg["supabase_key"], "Authorization": f"Bearer {token}"})
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            email = (json.load(r).get("email") or "").strip().lower()
    except Exception:  # noqa: BLE001
        return None
    if email not in [e.lower() for e in cfg["allowed_emails"]]:
        return None
    # Kit 1.9.26 (audit OF-005): never cached past the token's own expiry, and the cache stays small.
    exp = token_expiry(token)
    until = min(now + 300, exp) if exp else now + 60
    for t in [t for t, v in _token_cache.items() if v[1] <= now]:
        _token_cache.pop(t, None)
    while len(_token_cache) >= TOKEN_CACHE_MAX:
        _token_cache.pop(next(iter(_token_cache)), None)
    if until > now:
        _token_cache[token] = (email, until)
    return email


CLIENT_GONE = (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)


class QuietServer(ThreadingHTTPServer):
    """Kit 1.9.5: a browser or phone closing its connection early is normal; don't fill the window with
    crash reports for it (the owner's screenshot, 2026-12-17). Real errors still print."""

    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], CLIENT_GONE):
            return
        super().handle_error(request, client_address)


def make_handler(cfg: dict, lan: bool = False):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = f"OG-BOT-Drive/{VERSION}"

        def log_message(self, fmt, *args):  # quiet
            pass

        def handle_one_request(self):
            """Kit 1.9.40: one handler serves every request on a kept-open connection, so the body kept by body_bytes() must not
            outlive its request: the next one was given the previous body ("got 1564779 of 22457", owner, 24 Dec)."""
            self.__dict__.pop("_body", None)
            super().handle_one_request()
            if self.close_connection or hasattr(self, "_body"):
                return
            # Answered without reading the body: clear it, or it would be taken for the start of the next request.
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if self.headers.get("Transfer-Encoding") or not 0 <= n <= 2_000_000:
                self.close_connection = True
            elif n:
                self.rfile.read(n)

        def cors(self):
            origin = self.headers.get("Origin")
            if origin_allowed(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
                self.send_header("Access-Control-Allow-Private-Network", "true")

        def reply(self, code: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(code)
            self.cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            try:
                self.wfile.write(data)
            except CLIENT_GONE:
                pass  # the browser or phone closed the connection first: nothing to tell it

        def do_OPTIONS(self):
            self.send_response(204)
            self.cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def allowed(self) -> bool:
            if lan:
                # The home Wi-Fi door: only the other machine, signed with this machine's home key (body included,
                # each signature used once: kit 1.9.26).
                if lan_check(lan_load()["key"], self.headers.get("X-OG-LAN"), self.command, self.path,
                             self.body_bytes(), seen=lan_nonces):
                    return True
                self.reply(401, {"error": "not linked"})
                return False
            if not is_remote(self.headers):
                why = local_refusal(self.headers)
                if why:
                    self.reply(403, {"error": why})
                    return False
                return True
            if not origin_allowed(self.headers.get("Origin")) and self.headers.get("Origin"):
                self.reply(403, {"error": "origin not allowed"})
                return False
            auth = self.headers.get("Authorization", "")
            token = auth[7:] if auth.lower().startswith("bearer ") else ""
            if token and verify_token(token, cfg):
                return True
            self.reply(401, {"error": "sign in with a D.EV account"})
            return False

        def body_bytes(self) -> bytes:
            """The whole request body, read once and shared (the home door's signature covers it)."""
            if not hasattr(self, "_body"):
                if "chunked" in str(self.headers.get("Transfer-Encoding") or "").lower():
                    # Kit 1.9.35: a body can arrive in chunks with no length (through the tunnel); it was read as empty.
                    self._body = read_chunked(self.rfile, BODY_MAX)
                    if self._body is None:
                        self._body, self.close_connection = b"", True
                    return self._body
                n = int(self.headers.get("Content-Length") or 0)
                self._body = self.rfile.read(n) if 0 < n <= BODY_MAX else b""
                if n > BODY_MAX:
                    self.close_connection = True
            return self._body

        def body_json(self, limit: int = 2_000_000) -> dict:
            # Kit 1.9.38: the job inbox takes photos in the body (several MB), so it passes a bigger limit; before,
            # a queued Print 3D job was read as empty ("kind must be print", owner's phone, 24 Dec).
            if int(self.headers.get("Content-Length") or 0) > limit or len(self.body_bytes()) > limit:
                return {}  # the biggest honest one is a painted 3D model (Print 3D), well under half of this
            try:
                return json.loads(self.body_bytes() or b"{}")
            except Exception:  # noqa: BLE001
                return {}

        def route(self):
            path = urlsplit(self.path).path
            if path == "/og/forge":
                # Forge ON / OFF (game mode): this computer's studio, the desktop switches, a signed-in D.EV device.
                if self.allowed():
                    if self.command == "POST":
                        self.reply(200, set_forge(bool(self.body_json().get("on"))))
                    else:
                        self.reply(200, {"on": not forge_is_off(), "state": forge_state()})
                return
            if path == "/og/lan" and self.command == "GET":
                if self.allowed():
                    self.reply(200, lan_info())
                return
            if path == "/og/lan/trust" and self.command == "POST":
                # From this computer's studio, a signed-in D.EV device, or (signed) the other machine itself.
                if self.allowed():
                    b = self.body_json()
                    ok = lan_trust(str(b.get("id", "")), str(b.get("key", "")),
                                   b.get("ips") if isinstance(b.get("ips"), list) else None)
                    self.reply(200 if ok else 400, {"ok": ok})
                return
            if lan and (path == "/og/lan/key" or path == "/og/pair" or path.startswith("/lan/")):
                self.reply(403, {"error": "not over the home network"})
                return
            if path == "/og/lan/key" and self.command == "GET":
                if self.allowed():
                    self.reply(200, {"id": lan_me(), "key": lan_load()["key"], "ips": local_ips()})
                return
            m = re.match(r"^/lan/([a-z0-9-]{1,32})(/.*)$", self.path)
            if m:
                if self.allowed():
                    self.lan_relay(m.group(1), m.group(2))
                return
            if path == "/og/projects/save" and self.command == "POST":
                if self.allowed():
                    b = self.body_json()
                    self.reply(200, save_project(str(b.get("project", "")), b.get("files") or []))
                return
            if path == "/og/gallery":
                if self.allowed():
                    if self.command == "POST":
                        b = self.body_json()
                        self.reply(200, {"items": gallery_update(b.get("add"), b.get("remove"), bool(b.get("clear")))})
                    else:
                        self.reply(200, {"items": gallery_load()})
                return
            if path == "/og/comfy/progress":
                if self.allowed():
                    from urllib.parse import parse_qs
                    pid = (parse_qs(urlsplit(self.path).query).get("id") or [""])[0]
                    with _progress_lock:
                        p = dict(COMFY_PROGRESS.get(pid) or {})
                    p.pop("t", None)
                    self.reply(200, {"known": bool(p), **p})
                return
            if path == "/og/identity":
                if self.allowed():
                    self.reply(200, drive_identity())
                return
            if path == "/og/live":
                if self.allowed():
                    self.reply(200, live_stats())
                return
            if path == "/og/repair/key" and self.command == "POST":
                # Kit 1.9.39: the self-repair key, pasted in Settings -> Machines. Only over the encrypted link or on
                # this PC itself, never the plain home Wi-Fi door; the answer never contains the key.
                if lan:
                    self.reply(403, {"error": "not over the home network"})
                    return
                if not self.allowed():
                    return
                if repair is None:
                    self.reply(503, {"error": "self-repair module missing (og_self_repair.py)"})
                    return
                code, out = repair.set_key(str(self.body_json(10_000).get("token", "")), os.path.join(HERE, "og-drive.json"))
                self.reply(code, out)
                if code == 200 and state["public_url"]:
                    threading.Thread(target=register, args=(cfg,), daemon=True).start()  # diag.update_key now true
                return
            if path.startswith("/og/repair") or path in ("/og/errors", "/og/git/log"):
                if not self.allowed():
                    return
                if repair is None:
                    self.reply(503, {"error": "self-repair module missing (og_self_repair.py)"})
                elif path == "/og/errors" and self.command == "POST":
                    for e in (self.body_json().get("errors") or [])[:50]:
                        if isinstance(e, dict):
                            repair.report(e)
                    self.reply(200, {"ok": True})
                elif path == "/og/git/log" and self.command == "GET":
                    self.reply(200, repair.history())
                elif path == "/og/repair" and self.command == "GET":
                    self.reply(200, repair.status())
                elif path == "/og/repair/settings" and self.command == "POST":
                    b = self.body_json()
                    for k in ("auto", "push_main"):
                        if isinstance(b.get(k), bool):
                            repair.settings[k] = b[k]
                    repair.save()
                    self.reply(200, repair.status())
                elif path == "/og/repair/undo" and self.command == "POST":
                    self.reply(200, {"result": repair.undo_last()})
                elif path == "/og/repair/revert" and self.command == "POST":
                    self.reply(200, {"result": repair.revert(str(self.body_json().get("commit", "")) or None)})
                elif path == "/og/repair/diff" and self.command == "GET":
                    from urllib.parse import parse_qs
                    commit = (parse_qs(urlsplit(self.path).query).get("commit") or [""])[0]
                    self.reply(200, {"diff": repair.diff(commit)})
                elif path == "/og/repair/idea" and self.command == "POST":
                    b = self.body_json()
                    text = str(b.get("text", "")).strip()
                    self.reply(200 if text else 400, repair.add_idea(text, str(b.get("view", ""))) if text else {"error": "empty idea"})
                elif path == "/og/repair/hint" and self.command == "POST":
                    b = self.body_json()
                    ok = repair.set_hint(str(b.get("fingerprint", "")), str(b.get("hint", "")))
                    self.reply(200 if ok else 404, repair.status() if ok else {"error": "unknown error"})
                elif path == "/og/repair/retry" and self.command == "POST":
                    fp = str(self.body_json().get("fingerprint", ""))
                    if fp in repair.errors:
                        repair.errors[fp]["status"] = "new"
                        repair.settings["auto"] = True
                        repair.save()
                    self.reply(200, repair.status())
                else:
                    self.reply(404, {"error": "not found"})
                return
            if path == "/og/pair" and self.command == "POST":
                # Only from this computer's own studio, never through the tunnel or another website.
                origin = self.headers.get("Origin")
                if is_remote(self.headers) or (origin and not origin_allowed(origin)):
                    self.reply(403, {"error": "pair from this computer's studio"})
                    return
                ok = save_pairing(cfg, str(self.body_json().get("drive_key", "")))
                self.reply(200 if ok else 400, {"ok": ok})
                return
            if path == "/og/update" and self.command == "POST":
                # "Update now" from the studio (any signed-in D.EV device, or this computer).
                if self.allowed():
                    self.reply(200, check_kit_update())
                return
            if path == "/og/engine/prepare" and self.command == "POST":
                if self.allowed():
                    self.reply(200, prepare_engine(str(self.body_json().get("for", ""))))
                return
            if path == "/og/print" or path.startswith("/og/print/"):
                if self.allowed():
                    self.print_route(path)
                return
            if path == "/og/media" or path.startswith("/og/media/"):
                if self.allowed():
                    self.media_route(path)
                return
            if path == "/og/plan" and self.command == "POST":
                if self.allowed():
                    p = planner()
                    self.reply(*(p.plan(self.body_json()) if p else (503, {"error": "The planner isn't on this computer yet"})))
                return
            if path == "/og/cloud" and self.command == "POST":
                if self.allowed():
                    c = None if forge_is_off() else cloud()
                    self.reply(*(c.ask(self.body_json(400_000)) if c else (503, {"error": "Claude and ChatGPT aren't available here while the Forge is off"})))
                return
            if path == "/og/work" or path.startswith("/og/work/"):
                if self.allowed():
                    self.work_route(path)
                return
            if path == "/og/queue" or path.startswith("/og/queue/"):
                if self.allowed():
                    self.queue_route(path)
                return
            if path == "/og/jobs" or path.startswith("/og/jobs/"):
                if self.allowed():
                    self.jobs_route(path)
                return
            if path == "/og/chats" or path.startswith("/og/chats/"):
                if self.allowed():
                    self.chats_route(path)
                return
            if path == "/og/status":
                if self.command == "GET" and self.allowed():
                    self.reply(200, status_body())
                return
            if path == "/og/apps":
                # OG BOT's signal engine and copy bot on this PC: status (GET) or {action, app} (POST).
                if not self.allowed():
                    return
                if self.command == "GET":
                    st = apps_status()
                    state["apps"] = st
                    self.reply(200, st)
                    return
                b = self.body_json()
                app, action = b.get("app"), b.get("action")
                if app not in ("copier", "engine") or action not in ("start", "stop", "keep"):
                    self.reply(400, {"error": "app must be copier or engine; action start, stop or keep"})
                    return
                if action == "start":
                    s = apps_settings()
                    s[f"{app}_keep"] = True  # turning it on remotely also keeps it on
                    save_apps_settings(s)
                    res = start_app(app)
                elif action == "stop":
                    res = stop_copier() if app == "copier" else {"ok": False, "error": "use the signals control room to stop the engine"}
                else:
                    s = apps_settings()
                    s[f"{app}_keep"] = bool(b.get("on"))
                    save_apps_settings(s)
                    res = {"ok": True}
                state["apps"] = apps_status()
                self.reply(200, {**res, "apps": state["apps"]})
                return
            for prefix, port in (("/ollama", OLLAMA_PORT), ("/comfy", COMFY_PORT)):
                if path == prefix or path.startswith(prefix + "/"):
                    if self.allowed():
                        self.proxy(port, self.path[len(prefix):] or "/")
                    return
            self.reply(404, {"error": "not found"})

        do_GET = do_POST = do_DELETE = route

        def work_route(self, path: str):
            """Small jobs on the Intel: POST /og/work, GET and DELETE /og/work/<id> (og_worker.py)."""
            w, wid = worker(), path.rsplit("/", 1)[1] if path.count("/") == 3 else None
            if w is None or forge_is_off():
                self.reply(503, {"error": "Small jobs run on the Intel, with the Forge on"})
            elif self.command == "POST" and wid is None:
                self.reply(*w.add(self.body_json()))
            elif self.command in ("GET", "DELETE") and wid:
                self.reply(*(w.get(wid) if self.command == "GET" else w.cancel(wid)))
            else:
                self.reply(404, {"error": "not found"})

        def queue_route(self, path: str):
            """Job inbox (kit 1.9.31): GET /og/queue, POST /og/queue {kind, title, session, photos, make},
            DELETE /og/queue/<id>, POST /og/queue/<id>/retry. GPU jobs wait here for the RTX 5080 (og_queue.py)."""
            q = job_queue()
            if q is None:
                self.reply(503, {"error": "The job inbox isn't on this computer yet"})
            elif path == "/og/queue" and self.command == "GET":
                self.reply(200, {"jobs": q.list()})
            elif path == "/og/queue" and self.command == "POST":
                b = self.body_json(BODY_MAX)
                if lan and "copy" in b:  # the other PC's news of the same list
                    self.reply(200, {"copied": q.copy(b["copy"])})
                else:
                    self.reply(*q.add(b))
            elif path == "/og/queue/image" and self.command == "POST":  # start a queued picture on this PC's card
                book = job_book()
                if forge_is_off() or state["tier"] != "ultra" or book is None:
                    self.reply(503, {"error": "The RTX 5080 isn't ready on this computer"})
                    return
                before_engine(COMFY_PORT, "POST", "/prompt")
                note_use(COMFY_PORT)
                self.reply(*book.start_image(self.body_json(), lambda b: comfy_call("/prompt", b, 60)))
            elif self.command == "DELETE" and path.count("/") == 3:
                self.reply(*q.cancel(path.rsplit("/", 1)[1]))
            elif self.command == "POST" and path.count("/") == 4 and path.endswith("/retry"):
                self.reply(*q.retry(path.split("/")[3]))
            else:
                self.reply(404, {"error": "not found"})

        def jobs_route(self, path: str):
            """Job history: GET /og/jobs, POST {job, project} {stop} {remove} {copy}, GET /og/jobs/<id>/project."""
            book = job_book()
            if book is None:
                self.reply(503, {"error": "The job history isn't on this computer yet"})
            elif path != "/og/jobs":
                bits = path.split("/")[3:]
                found = book.project(bits[0]) if len(bits) == 2 and bits[1] == "project" and self.command == "GET" else None
                self.reply(200 if found else 404, found or {"error": "not found"})
            elif self.command == "GET":
                self.reply(200, book.view())
            else:
                b = self.body_json()
                if lan and "copy" in b:
                    self.reply(200, {"copied": book.copy(b["copy"])})
                elif isinstance(b.get("job"), dict):
                    j = book.update(b["job"], b.get("project"))
                    self.reply(200 if j else 400, {"state": j["state"]} if j else {"error": "that job isn't this computer's"})
                elif b.get("stop"):
                    j = book.stop(str(b["stop"]))
                    self.reply(200 if j else 404, {"state": j["state"]} if j else {"error": "that job isn't on this computer"})
                elif isinstance(b.get("remove"), list):
                    book.remove(b["remove"])
                    self.reply(200, {"ok": True})
                else:
                    self.reply(400, {"error": "send job, stop or remove"})

        def chats_route(self, path: str):
            """Chat history: GET /og/chats, POST {chat, was} {remove}, GET/POST /og/chats/<id>/<sha256> (one file)."""
            shelf, post = chat_shelf(), self.command == "POST"
            bits = path.split("/")[3:]
            if post and bits:
                n = int(self.headers.get("Content-Length") or 0)
                data = self.body_bytes()
                code, body = shelf.put(bits[0], bits[1], io.BytesIO(data), n if len(data) == n else -1) if shelf and len(bits) == 2 else (404, {"error": "not found"})
                self.close_connection = self.close_connection or code != 200  # the rest of the upload may still be coming
                self.reply(code, body)
            elif shelf is None:
                self.reply(503, {"error": "The chat history isn't on this computer yet"})
            elif bits:
                found = shelf.file(bits[0], bits[1]) if len(bits) == 2 else None
                if found:
                    self.send_file(found, "application/octet-stream")
                else:
                    self.reply(404, {"error": "not found"})
            elif not post:
                self.reply(200, shelf.view())
            else:
                b = self.body_json()
                if isinstance(b.get("remove"), list):
                    shelf.remove(b["remove"])
                    self.reply(200, {"ok": True})
                else:
                    self.reply(*shelf.save(b.get("chat"), b.get("was")))

        def print_route(self, path: str):
            """Print 3D: /og/print/setup, POST /og/print, /og/print/<id>, /og/print/<id>/<file>."""
            desk = print_desk()
            if desk is None:
                self.reply(503, {"error": "Print 3D isn't on this computer yet"})
                return
            post = self.command == "POST"
            if post and forge_is_off():
                self.reply(503, {"error": "Forge is off on this computer (game mode)", "forge_off": True})
            elif path == "/og/print/setup":
                self.reply(200, desk.start_setup(self.body_json().get("models") is not False) if post else desk.status())
            elif path == "/og/print" and post:
                b, book = self.body_json(), job_book()
                if book and book.stopped({"id": b.get("session")}):
                    self.reply(409, {"error": "Stopped."})
                    return
                session = b.get("session")
                code, body = desk.start(b, lambda: bool(book and session and book.stopped({"id": session})))
                if code == 400:
                    body = {**body, "error": f"{body.get('error', '')} [got {len(self.body_bytes())} of "
                                             f"{self.headers.get('Content-Length') or 'no length'}, "
                                             f"{self.headers.get('Transfer-Encoding') or 'plain'}, "
                                             f"{self.headers.get('Content-Type') or 'no type'}, keys: {','.join(sorted(b)[:8]) or 'none'}]"}
                    log(f"Print 3D refused a request ({body.get('error', '')[:80]}): length "
                        f"{self.headers.get('Content-Length')}, {self.headers.get('Transfer-Encoding') or 'not chunked'}, "
                        f"read {len(self.body_bytes())} bytes, keys {sorted(b)[:12]}")
                if book and code == 200 and session:
                    if b.get("request"):  # handed over by the Intel's inbox: nothing here leads it (Forge #49)
                        book.received(str(session), str(b.get("title") or ""), b.get("make"))
                    book.checking(str(b["session"]), body["id"], "styled" if b.get("style") else "print")
                self.reply(code, body)
            else:
                bits = path.split("/")[3:]
                job = desk.job(bits[0]) if bits and not post else None
                found = desk.file(bits[0], bits[1]) if job and len(bits) == 2 else None
                if found:
                    self.send_file(*found)
                elif job and len(bits) == 1:
                    self.reply(200, job)
                else:
                    self.reply(404, {"error": "not found"})

        def media_route(self, path: str):
            """Songs and videos: GET /og/media, POST /og/media {get}, POST /og/media/film, GET /og/media/film/<id>."""
            desk, post = media_desk(), self.command == "POST"
            bits = path.split("/")[3:]
            if desk is None:
                self.reply(503, {"error": "Songs and videos aren't on this computer yet"})
            elif post and forge_is_off():
                self.reply(503, {"error": "Forge is off on this computer (game mode)", "forge_off": True})
            elif not bits:
                self.reply(200, desk.get(str(self.body_json().get("get") or "")) if post else desk.status())
            elif bits == ["film"] and post:
                b, book = self.body_json(8_000_000), job_book()
                if book and book.stopped({"id": b.get("id")}):
                    self.reply(409, {"error": "Stopped."})
                    return
                self.reply(*desk.start_film(b))
            elif bits == ["file"] and not post:  # plays with ComfyUI off or the card away
                from urllib.parse import parse_qsl
                found = desk.finished(dict(parse_qsl(urlsplit(self.path).query)))
                if found:
                    self.send_file(*found)
                else:
                    self.reply(404, {"error": "not found"})
            else:
                f = desk.film(bits[1]) if len(bits) == 2 and bits[0] == "film" and not post else None
                self.reply(200 if f else 404, f or {"error": "not found"})

        def send_file(self, path: str, ctype: str):
            with open(path, "rb") as f:
                self.send_response(200)
                self.cors()
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(os.path.getsize(path)))
                self.end_headers()
                try:
                    shutil.copyfileobj(f, self.wfile, 1 << 16)
                except CLIENT_GONE:
                    pass

        def proxy(self, port: int, target: str):
            body = self.body_bytes() or None
            if forge_is_off():
                # Game mode: say so (503), so the studio moves the call to the other machine.
                self.reply(503, {"error": "Forge is off on this computer (game mode)", "forge_off": True})
                return
            if port == OLLAMA_PORT and body and self.command == "POST" and target.startswith("/api/pull"):
                try:
                    name = json.loads(body).get("model") or json.loads(body).get("name") or ""
                    if model_too_big(name):
                        self.reply(403, {"error": f"{name} is over the {MAX_PARAMS_B}B limit for 16 GB VRAM"})
                        return
                except Exception:  # noqa: BLE001
                    pass
            book = tag = None
            if port == COMFY_PORT and body and self.command == "POST" and urlsplit(target).path == "/prompt":
                try:  # a render: into the job history
                    tag = (json.loads(body).get("extra_data") or {}).get("og") or {}
                    book = job_book()
                except Exception:  # noqa: BLE001
                    pass
                if book and book.stopped(tag):
                    self.reply(409, {"error": {"message": "Stopped."}})  # from another device
                    return
            if port == OLLAMA_PORT and self.command == "POST" and target.startswith(("/api/chat", "/api/generate", "/v1/")):
                wait = chat_waits(body)
                if wait:
                    self.reply(*wait)
                    return
            heard, working = b"", real_use(port, self.command, target)
            if working:
                note_use(port)
            try:
                before_engine(port, self.command, target)
            except Exception as e:  # noqa: BLE001
                log(f"GPU handoff skipped: {e}")
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=900)
                conn.request(self.command, target, body,
                             {"Content-Type": self.headers.get("Content-Type", "application/json")})
                resp = conn.getresponse()
            except OSError:
                if port == COMFY_PORT:
                    threading.Thread(target=comfy_keeper_tick, daemon=True).start()
                    self.reply(503, {"error": "ComfyUI is not running", "state": comfy_state(),
                                     "detail": comfy_last_error()})
                    return
                self.reply(502, {"error": "engine not running"})
                return
            self.send_response(resp.status)
            self.cors()
            self.send_header("Content-Type", resp.getheader("Content-Type", "application/octet-stream"))
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            if book and resp.status == 200:
                try:  # noted before the answer goes back, so it's in the book even if the device is gone
                    heard = resp.read()
                    pid = json.loads(heard).get("prompt_id")
                    if pid:
                        book.queued(tag, str(pid))
                except Exception as e:  # noqa: BLE001
                    log(f"Job history: {type(e).__name__}")
            try:
                while True:
                    chunk, heard = heard or resp.read1(65536), b""
                    if not chunk:
                        break
                    if working:
                        note_use(port)  # a long answer is still being written
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                    self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                conn.close()

        def lan_relay(self, pid: str, target: str):
            """Pass a studio call on to the other machine over the home Wi-Fi."""
            body = self.body_bytes() or None
            peer, key = lan_peer(pid), lan_load()["trust"].get(pid)
            if not peer or not key:
                self.reply(502, {"error": f"{pid} is not on the home Wi-Fi right now" if not peer else f"{pid} is not linked yet"})
                return
            try:
                conn = http.client.HTTPConnection(peer["ip"], peer["port"], timeout=900)
                conn.request(self.command, target, body,
                             {"Content-Type": self.headers.get("Content-Type", "application/json"),
                              "X-OG-LAN": lan_header(key, self.command, target, body)})
                resp = conn.getresponse()
            except OSError:
                with _lan_lock:
                    lan_peers.pop(pid, None)  # gone: the studio falls back to the internet link
                self.reply(502, {"error": f"{pid} didn't answer on the home Wi-Fi"})
                return
            self.send_response(resp.status)
            self.cors()
            self.send_header("Content-Type", resp.getheader("Content-Type", "application/octet-stream"))
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            try:
                while True:
                    chunk = resp.read1(65536)
                    if not chunk:
                        break
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                    self.wfile.flush()
                self.wfile.write(b"0\r\n\r\n")
            except CLIENT_GONE:
                pass
            finally:
                conn.close()

    return Handler


def save_pairing(cfg: dict, key: str) -> bool:
    """Store this machine's own pairing key (from the studio's 1-click Pair) and go online."""
    if not re.fullmatch(r"[0-9a-f]{64}", key or ""):
        return False
    path = os.path.join(HERE, "og-drive.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:  # noqa: BLE001
        data = {}
    data.update({"drive_key": key, "remote": True})
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    cfg["drive_key"], cfg["remote"] = key, True
    log("Paired: this machine now tells your other machines where it is")
    if state["public_url"]:
        threading.Thread(target=register, args=(cfg,), daemon=True).start()
    return True


def model_size_b(name: str) -> float | None:
    """The size a model behaves like on the 16 GB card: FITS_LIKE_B first, else the number in its tag. Pure + tested."""
    n = name.lower().strip()
    n = n if ":" in n else f"{n}:latest"
    if n in FITS_LIKE_B:
        return float(FITS_LIKE_B[n])
    m = re.search(r":(\d+(?:\.\d+)?)b\b", n)
    return float(m.group(1)) if m else None


def model_too_big(name: str) -> bool:
    size = model_size_b(name)
    return bool(size and size > MAX_PARAMS_B)


def machine_id(hw: dict) -> str:
    """Which of the owner's computers this is: the always-on Intel PC, or the GPD Pocket 4
    (Ryzen 9, 32 GB; docked to the RTX 5080 eGPU at home). og-drive.json "machine" overrides."""
    want = str(load_config().get("machine") or "").strip().lower()
    if re.fullmatch(r"[a-z0-9-]{1,32}", want):
        return want
    return "intel" if re.search(r"intel", str(hw.get("cpu") or ""), re.I) else "pocket"


def status_body() -> dict:
    return {"ok": True, "version": VERSION, "hardware": state["hardware"], "tier": state["tier"],
            "roster": SMOOTH if state["hardware"].get("smooth") else ROSTER[state["tier"]],
            "smooth_models": state.get("smooth_pull"),
            "beast_models": state.get("beast_pull"),
            "media": media_status(),  # kit 1.9.41: the song and video models (og_media.py)
            "services": {"ollama": port_open(OLLAMA_PORT), "comfyui": port_open(COMFY_PORT)},
            "comfy": {"state": comfy_state(), "error": comfy_last_error() if comfy_state() == "crashed" else ""},
            "apps": state.get("apps"),  # OG BOT's signal engine and copy bot (refreshed every minute)
            "beast": state["tier"] == "ultra",
            "brain": part_view("og_brain"),    # who's in charge (docs/INTERFACE_CONTRACT.md)
            "cloud": cloud_view(),             # Claude and ChatGPT on the owner's plans
            "worker": part_view("og_worker"),  # small jobs on the Intel
            "planner": planner_ready(),  # kit 1.9.32: Claude can plan Create ideas here (og_plan.py)
            "claude_usage": claude_usage(),  # kit 1.9.33: warn at 30% of the Claude plan left
            "online": state["online"], "public_url": state["public_url"], "registered": state["registered"],
            "remote_note": state["remote_note"],
            "home_link": {"port": LAN_PORT, "peers": [p["id"] for p in lan_live()]},
            "forge_off": forge_is_off(), "forge_state": forge_state(),
            "kit": {"auto_update": True, "latest": state.get("kit_latest"), "checked_at": state.get("kit_checked_at")},
            "last_model_update": state["last_update"], "log": state["log"][-15:],
            "self_repair": repair.readiness() if repair else None}


# ── 4. going online: tunnel + registration ─────────────────────────────────────
def internet(cfg: dict) -> bool:
    try:
        urllib.request.urlopen(f"{cfg['supabase_url']}/auth/v1/health", timeout=5)
        return True
    except urllib.error.HTTPError:
        return True  # reachable, just not 200
    except Exception:  # noqa: BLE001
        return False


def register(cfg: dict) -> None:
    if not cfg.get("drive_key") or not state["public_url"]:
        state["remote_note"] = "not_paired" if not cfg.get("drive_key") else "tunnel_starting"
        if not cfg.get("drive_key"):
            log("Not paired yet: Setup Guide -> Drive kit -> Pair this drive (remote access stays off)")
        return
    # A small health report rides along (read by a Claude with database access when a machine is unreachable).
    diag = {"kit": VERSION, "move_home": state.get("move_home"), "tunnel_ok": state.get("tunnel_ok"), "tunnel_restarts": state.get("tunnel_restarts", 0),
            "tunnel_log": [ln for ln in state.get("tunnel_log", []) if "ERR" in ln or "WRN" in ln or "exited" in ln][-8:],
            "storage": state.get("storage"), "card": state.get("card"), "card_note": state.get("card_note"),
            "clear_note": state.get("clear_note"), "reconnect": state.get("reconnect"), "beast_models": state.get("beast_pull"), "media": media_status(), "print_test": print_test_status(),
            "engine": {"state": comfy_state(), "steady": bool(steady_args()), "fixes": len(comfy_keep.get("fixes", [])),  # kit 1.9.57
                       **(comfy_stats() if state["tier"] == "ultra" else {}), "long_job": long_job()},
            # Whether this computer could still update itself with the repo private (true/false only, never the key).
            "update_key": bool(str(cfg.get("github_token") or "").strip()),
            "at": int(time.time())}
    try:
        with open(os.path.join(HERE, "logs", "cleared.json"), encoding="utf-8") as f:
            diag["storage"] = {**(diag["storage"] or {}), "cleared": json.load(f)}  # as it stands now, even half-way
    except (OSError, ValueError):
        pass
    body = json.dumps({"p_key": cfg["drive_key"], "p_url": state["public_url"],
                       "p_hardware": {**state["hardware"], "diag": diag},
                       "p_machine": state["hardware"].get("machine") or "primary"}).encode()
    req = urllib.request.Request(f"{cfg['supabase_url']}/rest/v1/rpc/register_drive", data=body, method="POST",
                                 headers={"apikey": cfg["supabase_key"], "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            ok = json.load(r) is True
        was = state["registered"]
        state["registered"] = ok
        state["remote_note"] = "" if ok else "key_rejected"
        if ok != was or not ok:  # the 5-minute heartbeat stays quiet
            log("Remote access ON: the studio can reach this drive from any device" if ok else "Pairing key rejected: pair this machine again")
    except Exception as e:  # noqa: BLE001
        state["remote_note"] = "register_failed"
        log(f"Registration failed: {e}")


TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


# ── Pinned downloads (kit 1.9.30, audit OF-004; the owner, 2026-12-24: "Yes pin the downloads") ──
# Exact versions, never "latest". Every file is checked against its SHA-256 before it is used: the checksum here when
# filled in, else the one GitHub publishes for that exact release file. No checksum, or a wrong one: not installed.
# To move to a newer version, change the tag here (and test it on one PC first).
PINNED = {
    "cloudflared": ("cloudflare/cloudflared", "2026.12.2", "cloudflared-windows-amd64.exe"),
    "comfyui": ("Comfy-Org/ComfyUI", "v0.50.0", "ComfyUI_windows_portable_nvidia.7z"),
    "ollama": ("ollama/ollama", "v0.40.25", "ollama-windows-amd64.zip"),
}
PIN_SHA256: dict[str, str] = {}  # name -> sha256, preferred over GitHub's when known


def pinned_url(name: str) -> str:
    repo, tag, asset = PINNED[name]
    return f"https://github.com/{repo}/releases/download/{tag}/{asset}"


def published_sha256(name: str, fetch=None) -> str | None:
    """The SHA-256 GitHub publishes for the pinned file (its release asset `digest`). None when it can't be had."""
    if PIN_SHA256.get(name):
        return PIN_SHA256[name].lower()
    repo, tag, asset = PINNED[name]
    try:
        raw = (fetch or fetch_bytes)(f"https://api.github.com/repos/{repo}/releases/tags/{tag}")
        for a in json.loads(raw).get("assets") or []:
            d = str(a.get("digest") or "")
            if a.get("name") == asset and re.fullmatch(r"sha256:[0-9a-f]{64}", d):
                return d.split(":", 1)[1]
    except Exception:  # noqa: BLE001
        return None
    return None


def file_sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(8 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def check_download(path: str, name: str, fetch=None) -> None:
    """Raise (and delete the file) unless it matches the pinned file's checksum. Tested."""
    want = published_sha256(name, fetch)
    if not want:
        os.remove(path)
        raise OSError(f"couldn't confirm the {name} download (no checksum available): not installed, will try again later")
    if file_sha256(path) != want:
        os.remove(path)
        raise OSError(f"the {name} download didn't match its checksum and was thrown away")


CLOUDFLARED_URL = pinned_url("cloudflared")


def ensure_cloudflared() -> str | None:
    """Use cloudflared from the drive; when online and missing, fetch the official build once."""
    target = os.path.join(ROOT, "cloudflared", "cloudflared.exe")
    exe = find_exe(target, os.path.join(HERE, "cloudflared.exe"), "cloudflared")
    if exe or not IS_WIN:
        return exe
    try:
        log("Downloading cloudflared (official Cloudflare release, one time)...")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        tmp = target + ".part"
        urllib.request.urlretrieve(CLOUDFLARED_URL, tmp)
        check_download(tmp, "cloudflared")
        os.replace(tmp, target)
        return target
    except Exception as e:  # noqa: BLE001
        log(f"Couldn't download cloudflared: {e}")
        return None


def run_tunnel(cfg: dict) -> subprocess.Popen | None:
    if not cfg.get("drive_key"):
        register(cfg)  # logs the "pair this drive" hint
        return None
    exe = ensure_cloudflared()
    if not exe:
        log("cloudflared not available: remote access off (local use still works)")
        return None
    # Keep the address: a tunnel left running by the previous drive server (a kit update or restart)
    # is reused. A new address takes minutes to show up in DNS, and devices meanwhile see the machine
    # as off, so the address should only change when the tunnel itself is gone.
    saved = load_tunnel_record()
    if saved and pid_is_cloudflared(saved["pid"]):
        state["public_url"], state["tunnel_since"] = saved["url"], saved.get("started", time.time())
        log(f"Tunnel kept: {saved['url']}")
        register(cfg)
        return AdoptedTunnel(saved["pid"])
    if IS_WIN:
        # Tunnels left behind by earlier copies all point here: only ours stays.
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'cloudflared*' -and "
                        f"$_.CommandLine -and $_.CommandLine.Contains('127.0.0.1:{PORT}') }} | "
                        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=30, creationflags=0x08000000)
    os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
    logpath = os.path.join(HERE, "logs", "cloudflared.log")
    out = open(logpath, "w", encoding="utf-8")  # noqa: SIM115  (a file, not a pipe: it outlives this server)
    p = subprocess.Popen([exe, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{PORT}"],
                         stdout=out, stderr=subprocess.STDOUT,
                         creationflags=0x08000000 if IS_WIN else 0)
    out.close()
    state["tunnel_log"] = []

    def reader():
        with open(logpath, encoding="utf-8", errors="replace") as f:
            while True:
                line = f.readline()
                if not line:
                    if p.poll() is not None:
                        break
                    time.sleep(0.5)
                    continue
                state["tunnel_log"] = (state["tunnel_log"] + [line.strip()[:240]])[-30:]
                m = TUNNEL_URL.search(line)
                if m and m.group(0) != state["public_url"] and "api.trycloudflare.com" not in m.group(0):
                    state["public_url"] = m.group(0)
                    state["tunnel_since"] = time.time()
                    save_tunnel_record(p.pid, state["public_url"])
                    log(f"Tunnel up: {state['public_url']}")
                    register(cfg)
        state["tunnel_log"] = (state["tunnel_log"] + [f"cloudflared exited ({p.poll()})"])[-30:]
    threading.Thread(target=reader, daemon=True).start()
    return p


def tunnel_record_path() -> str:
    return os.path.join(HERE, "tunnel.json")


def save_tunnel_record(pid: int, url: str) -> None:
    try:
        with open(tunnel_record_path(), "w", encoding="utf-8") as f:
            json.dump({"pid": pid, "url": url, "started": time.time()}, f)
    except OSError:
        pass


def load_tunnel_record() -> dict | None:
    try:
        with open(tunnel_record_path(), encoding="utf-8") as f:
            rec = json.load(f)
        return rec if isinstance(rec.get("pid"), int) and TUNNEL_URL.fullmatch(rec.get("url", "")) else None
    except (OSError, ValueError, AttributeError):
        return None


def pid_is_cloudflared(pid: int) -> bool:
    return pid_is(pid, "cloudflared")


def pid_is(pid: int, name: str) -> bool:
    """Is that process still the one we started? (Windows reuses process ids, so check its name too.)"""
    if not IS_WIN:
        try:
            with open(f"/proc/{pid}/comm", encoding="utf-8") as f:
                return name in f.read()
        except OSError:
            return False
    try:
        out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH"], capture_output=True, text=True,
                             timeout=15, creationflags=0x08000000).stdout
        return name in out.lower()
    except Exception:  # noqa: BLE001
        return False


class AdoptedTunnel:
    """A tunnel started by the previous drive server, followed by its process id."""

    def __init__(self, pid: int):
        self.pid = pid

    def poll(self):
        return None if pid_is_cloudflared(self.pid) else 1

    def terminate(self):
        if IS_WIN:
            subprocess.run(["taskkill", "/PID", str(self.pid), "/F"], capture_output=True, timeout=15,
                           creationflags=0x08000000)


def smooth_missing(installed: list[str]) -> list[str]:
    """The smooth models this computer doesn't have yet. Pure + tested."""
    norm = lambda t: t if ":" in t else f"{t}:latest"  # noqa: E731
    have = {norm(i) for i in installed}
    return [m for m in SMOOTH if norm(m) not in have]


def beast_on() -> bool:
    """The RTX 5080 is docked and verified (the same test the studio's beast look uses)."""
    hw = state.get("hardware") or {}
    return state.get("tier") == "ultra" and bool(hw.get("rtx5080"))


def beast_missing(installed: list[str]) -> list[str]:
    """The beast-mode models this computer doesn't have yet. Pure + tested."""
    norm = lambda t: t if ":" in t else f"{t}:latest"  # noqa: E731
    have = {norm(i) for i in installed}
    return [m for m in WRITES + SEES + BEAST if norm(m) not in have]


def beast_pull_ready(online: bool, beast: bool, forge_off: bool, ollama_up: bool, rendering: bool, free_gb: float | None) -> str:
    """Why a beast download can or can't start right now: "go", or what it's waiting for. Pure + tested."""
    if not beast:
        return "waiting for the RTX 5080 (beast mode)"
    if forge_off:
        return "waiting: the Forge is off (game mode)"
    if not online:
        return "waiting for the internet"
    if not ollama_up:
        return "waiting for the AI engine"
    if rendering:
        return "waiting for the render to finish"
    if free_gb is not None and free_gb < BEAST_FREE_GB:
        return f"not enough space: {free_gb:.0f} GB free, needs {BEAST_FREE_GB} GB"
    return "go"


def beast_loop() -> None:
    """Kit 1.9.24: the first time beast mode is on, download the BEAST models (gpt-oss:20b), then warm the best one.
    Checks every 5 minutes, never during a render, in game mode, offline or short of space; a failed download tries
    again an hour later. Progress in /og/status beast_models (and the heartbeat, so the studio sees it from anywhere)."""
    time.sleep(120)
    retry_at = 0.0
    while True:
        try:
            installed = None
            if port_open(OLLAMA_PORT):
                with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
                    installed = [m["name"] for m in json.load(r).get("models", [])]
            todo = beast_missing(installed) if installed is not None else WRITES + SEES + BEAST
            if installed is not None and not todo:
                state["beast_pull"] = {"model": None, "ok": True, "note": "ready", "have": list(BEAST)}
                return
            models_dir = os.path.join(ROOT, "ollama", "models")
            try:
                free_gb = shutil.disk_usage(models_dir if os.path.isdir(models_dir) else ROOT).free / 1e9
            except OSError:
                free_gb = None
            why = beast_pull_ready(state["online"], beast_on(), forge_is_off(), installed is not None,
                                   comfy_working(), free_gb)
            if why != "go" or time.time() < retry_at:
                state["beast_pull"] = {"model": todo[0] if todo else None, "ok": False,
                                       "note": why if why != "go" else "will try again soon"}
            else:
                for m in todo:
                    state["beast_pull"] = {"model": m, "ok": False, "note": "downloading"}
                    log(f"Beast mode: downloading {m}")
                    req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/pull", method="POST",
                                                 data=json.dumps({"model": m, "stream": False}).encode(),
                                                 headers={"Content-Type": "application/json"})
                    urllib.request.urlopen(req, timeout=4 * 3600).read()
                    log(f"Beast mode: {m} is in")
                state["beast_pull"] = {"model": None, "ok": True, "note": "ready", "have": list(BEAST)}
                threading.Thread(target=warm_up, daemon=True).start()
                return
        except Exception as e:  # noqa: BLE001
            log(f"Beast mode download: {e}")
            state["beast_pull"] = {"model": (state.get("beast_pull") or {}).get("model") or BEAST[0], "ok": False, "note": f"failed, trying again in an hour: {str(e)[:120]}"}
            retry_at = time.time() + 3600
        time.sleep(300)


def smooth_loop() -> None:
    """Smooth mode (kit 1.9.6): download the small, fast models once Ollama is up and the internet is there.
    Tries again every hour for any that failed; stops when all are in. Progress in /og/status smooth_models."""
    time.sleep(90)
    while True:
        if not state["hardware"].get("smooth"):
            return
        if state["online"] and port_open(OLLAMA_PORT):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
                    installed = [m["name"] for m in json.load(r).get("models", [])]
            except Exception:  # noqa: BLE001
                installed = None
            if installed is not None:
                todo = smooth_missing(installed)
                if not todo:
                    state["smooth_pull"] = {"done": len(SMOOTH), "of": len(SMOOTH), "model": None, "ok": True}
                    return
                failed = 0
                for n, m in enumerate(todo):
                    state["smooth_pull"] = {"done": len(SMOOTH) - len(todo) + n, "of": len(SMOOTH), "model": m, "ok": False}
                    log(f"Smooth mode: downloading {m}")
                    try:
                        req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/pull", method="POST",
                                                     data=json.dumps({"model": m, "stream": False}).encode(),
                                                     headers={"Content-Type": "application/json"})
                        urllib.request.urlopen(req, timeout=3 * 3600).read()
                    except Exception as e:  # noqa: BLE001
                        failed += 1
                        log(f"Smooth mode: {m} didn't download ({e}); trying again within the hour")
                if not failed:
                    continue  # re-check: all in now
        time.sleep(3600)


def big_models_to_remove(installed: list[str]) -> list[str]:
    """The 14B models on a smooth computer, once it has a small one to work with. Pure + tested."""
    if len(smooth_missing(installed)) == len(SMOOTH):
        return []
    return [m for m in installed if re.search(r":14b\b", m.lower())]


def intel_cleanup() -> None:
    """Once (the owner, 2026-12-22: "Yes delete the 14B models from Intel"): it's far too slow for them. A 14B the
    owner installs there later is left alone."""
    marker = os.path.join(HERE, "logs", "big-models-removed")
    time.sleep(120)
    while state["hardware"].get("smooth") and not os.path.exists(marker):
        if not forge_is_off() and port_open(OLLAMA_PORT):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
                    models = {m["name"]: m.get("size", 0) for m in json.load(r).get("models", [])}
                todo = big_models_to_remove(list(models))
                if todo or len(smooth_missing(list(models))) < len(SMOOTH):
                    for name in todo:
                        req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/delete", method="DELETE",
                                                     data=json.dumps({"model": name}).encode(),
                                                     headers={"Content-Type": "application/json"})
                        urllib.request.urlopen(req, timeout=120).read()
                    gb = sum(models[n] for n in todo) / 1e9
                    if todo:
                        log(f"Removed {', '.join(todo)} ({gb:.0f} GB)")
                    os.makedirs(os.path.dirname(marker), exist_ok=True)
                    with open(marker, "w", encoding="utf-8") as f:
                        json.dump({"removed": todo, "gb": round(gb, 1)}, f)
                    return
            except Exception as e:  # noqa: BLE001
                log(f"Removing the 14B models: {e}; trying again in 10 minutes")
        time.sleep(600)


# ── where the AI sits (kit 1.9.12): drives and AI folder sizes in the health report, so a move is never a guess ──
def ai_places(env=os.environ) -> dict[str, str]:
    """Known AI folders on this computer, by a plain label. Pure + tested."""
    home, local, data = env.get("USERPROFILE", ""), env.get("LOCALAPPDATA", ""), env.get("ProgramData", "")
    out = {"forge": ROOT}
    if home:
        out.update({"ollama_default_models": os.path.join(home, ".ollama", "models"),
                    "huggingface": os.path.join(home, ".cache", "huggingface"),
                    "lm_studio": os.path.join(home, ".lmstudio"),
                    "comfyui_documents": os.path.join(home, "Documents", "ComfyUI")})
    if local:
        out.update({"ollama_app": os.path.join(local, "Programs", "Ollama"), "forge_first_setup": os.path.join(local, "OG-BOT")})
    if data:
        out["signal_engine_ai"] = os.path.join(data, "OG-SIGNAL-ENGINE", "Local-AI")
    return out


def storage_report() -> dict:
    """Free space per drive and the size of each AI folder. No file names, no user names."""
    drives = []
    for letter in "CDEFGHIJKLMNOPQRSTUVWXYZ" if IS_WIN else "":
        root = letter + ":" + os.sep
        try:
            u = shutil.disk_usage(root)
            kind = {2: "removable", 3: "fixed"}.get(ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(root)), "other")
            drives.append({"drive": letter, "free_gb": round(u.free / 1e9), "size_gb": round(u.total / 1e9), "kind": kind})
        except OSError:
            continue
    places = {}
    for label, path in ai_places().items():
        if os.path.isdir(path):
            places[label] = {"drive": os.path.splitdrive(os.path.realpath(path))[0][:2], "gb": round(folder_size(path) / 1e9, 1)}
    out = {"at": int(time.time()), "drives": drives, "ai": places}
    if state.get("ollama_app_note"):
        out["ollama_app_note"] = state["ollama_app_note"]  # why remove_ollama_app left it
    try:
        with open(os.path.join(HERE, "logs", "big-models-removed"), encoding="utf-8") as f:
            out["removed"] = json.load(f)
    except (OSError, ValueError):
        pass
    try:
        with open(os.path.join(HERE, "logs", "disk-map.json"), encoding="utf-8") as f:
            out["system_drive"] = json.load(f)
    except (OSError, ValueError):
        pass
    try:
        with open(os.path.join(HERE, "logs", "cleared.json"), encoding="utf-8") as f:
            out["cleared"] = json.load(f)  # sizes and counts only
    except (OSError, ValueError):
        pass
    return out


# Folders worth looking inside; everything else is one total (kit 1.9.16; the owner, 2026-12-22: "what is taking up so
# much space on c drive"). Only sizes and program folder names leave the PC: never file names, the account's name, or
# what's inside Documents, Pictures and the like.
SPLIT_UP = {"", "program files", "program files (x86)", "programdata", "programdata\\package cache", "users", "users\\you",
            "users\\you\\appdata", "users\\you\\appdata\\local", "users\\you\\appdata\\local\\programs",
            "users\\you\\appdata\\local\\packages", "users\\you\\appdata\\roaming", "users\\you\\appdata\\locallow",
            "program files (x86)\\steam", "program files (x86)\\steam\\steamapps", "program files (x86)\\steam\\steamapps\\common",
            "program files\\epic games", "program files\\modifiablewindowsapps", "xboxgames", "games", "windows"}


def disk_map(root: str, me: str, least: float = 5e8, most: int = 40, rest=lambda: time.sleep(0.001)) -> dict:
    """What fills a drive: its biggest folders, read-only. Links and cloud files that aren't on the disk don't count. Tested."""
    sizes: dict[str, int] = {}
    closed = 0
    root, me = root.rstrip("\\/") + os.sep, os.path.normcase(me)
    todo = [(root, "", True)]             # folder, the label its files count for, may it be split up?
    seen = 0
    while todo:
        folder, label, split = todo.pop()
        seen += 1
        if seen % 50 == 0:
            rest()                        # Windows makes the shortest pause 15 ms: once per folder took an hour
        try:
            entries = list(os.scandir(folder))
        except OSError:
            closed += 1                   # Windows keeps some folders to itself (restore points)
            continue
        for e in entries:
            try:
                st = e.stat(follow_symlinks=False)
                flags = getattr(st, "st_file_attributes", 0)
                if e.is_symlink() or flags & 0x400:            # a link or junction: counted where it really is
                    continue
                if e.is_dir(follow_symlinks=False):
                    inside = split
                    name = label
                    if split:
                        own = os.path.normcase(e.path) == me
                        name = "\\".join(filter(None, [label, "You" if own else e.name]))
                        if label.lower() == "users" and not own and e.name.lower() not in ("public", "default"):
                            name = "Users\\another account"
                        inside = name.lower() in SPLIT_UP
                    todo.append((e.path, name, inside))
                elif not flags & 0x441000:                     # OneDrive files kept only online
                    at = e.name if split and not label and e.name.lower().endswith(".sys") else (label + " (loose files)" if split else label)
                    sizes[at] = sizes.get(at, 0) + st.st_size
            except OSError:
                continue
    big = sorted(((n, s) for n, s in sizes.items() if s >= least), key=lambda x: -x[1])[:most]
    return {"at": int(time.time()), "counted_gb": round(sum(sizes.values()) / 1e9, 1), "closed": closed,
            "biggest": [{"name": n.strip(), "gb": round(s / 1e9, 1)} for n, s in big]}


def disk_map_loop(cfg: dict) -> None:
    """Once a day on the Pocket 4, whose C: is nearly full. The answer waits in logs/disk-map.json between starts."""
    if not IS_WIN or machine_id(state["hardware"]) != "pocket":
        return
    saved = os.path.join(HERE, "logs", "disk-map.json")
    time.sleep(120)
    while True:
        try:
            if not os.path.exists(saved) or time.time() - os.path.getmtime(saved) > 86400:
                found = disk_map(os.environ.get("SystemDrive", "C:"), os.environ.get("USERPROFILE", ""))
                os.makedirs(os.path.dirname(saved), exist_ok=True)
                with open(saved, "w", encoding="utf-8") as f:
                    json.dump(found, f)
                state["storage"] = storage_report()
                if state["online"] and state["public_url"]:
                    register(cfg)
        except Exception as e:  # noqa: BLE001
            log(f"Disk map skipped: {e}")
        time.sleep(600)


def programs_running(names: tuple[str, ...]) -> bool:
    out = subprocess.run(["tasklist", "/FO", "CSV", "/NH"], capture_output=True, text=True, errors="replace",
                         timeout=30, creationflags=0x08000000).stdout.lower()
    return any(f'"{n}"' in out for n in names)


def clear_loop(cfg: dict) -> None:
    """Kit 1.9.19 (the owner, 2026-12-22: "Yes clear"): five leftovers off the Pocket's C:, once (og_clear.py)."""
    if not IS_WIN or machine_id(state["hardware"]) != "pocket" or not is_home_root():
        return
    time.sleep(60)
    before = None
    while True:
        done = False
        try:
            r = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                               capture_output=True, text=True, timeout=30, creationflags=0x08000000)
            desk = r.stdout.strip()
            logs = os.path.join(HERE, "logs")
            done = kit_module("og_clear").Clearer(logs, os.environ, desk if os.path.isdir(desk) else "",
                                                  programs_running, log=log).step()
            now = storage_report()
            told = {k: v for k, v in (now.get("cleared") or {}).items() if k != "at"}
            if told != before:
                if before is not None or told.get("freed_gb"):
                    with contextlib.suppress(OSError):
                        os.remove(os.path.join(logs, "disk-map.json"))  # measured again within 10 minutes
                before = told
                state["storage"] = now
                if state["online"] and state["public_url"]:
                    register(cfg)
        except Exception as e:  # noqa: BLE001
            state["clear_note"] = type(e).__name__
            log(f"Clearing C: {e}")
        if done:
            return
        time.sleep(300)


def storage_loop(cfg: dict) -> None:
    time.sleep(180)
    while True:
        try:
            state["storage"] = storage_report()
            if state["online"] and state["public_url"]:
                register(cfg)
        except Exception as e:  # noqa: BLE001
            log(f"Storage report skipped: {e}")
        time.sleep(6 * 3600)


def update_models() -> None:
    """Weekly, when online: re-pull installed roster models (only changed layers download)."""
    marker = os.path.join(HERE, "logs", "last-model-update")
    try:
        if time.time() - os.path.getmtime(marker) < 7 * 86400:
            state["last_update"] = int(os.path.getmtime(marker))
            return
    except OSError:
        pass
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
            installed = {m["name"] for m in json.load(r).get("models", [])}
    except Exception:  # noqa: BLE001
        return
    norm = lambda t: t if ":" in t else f"{t}:latest"  # noqa: E731
    roster = SMOOTH if state["hardware"].get("smooth") else ROSTER["ultra"] + ROSTER["handheld"] + SMOOTH
    todo = [m for m in dict.fromkeys(roster) if norm(m) in {norm(i) for i in installed} and not model_too_big(m)]
    log(f"Weekly model refresh: {len(todo)} roster models")
    for m in todo:
        try:
            req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/pull", method="POST",
                                         data=json.dumps({"model": m, "stream": False}).encode(),
                                         headers={"Content-Type": "application/json"})
            urllib.request.urlopen(req, timeout=3600).read()
        except Exception as e:  # noqa: BLE001
            log(f"Refresh of {m} failed: {e}")
            return
    os.makedirs(os.path.dirname(marker), exist_ok=True)
    open(marker, "w").close()  # noqa: SIM115
    state["last_update"] = int(time.time())
    log("Model refresh done")


# ── 5. the kit updates itself (from kit 1.8.0: no more re-running the setup) ─────
KIT_RAW = "https://raw.githubusercontent.com/ogstreamz196/OG-BOT-AI-FORGE/main/scripts/"
KIT_FILES = ["og-drive-server.py", "og_self_repair.py", "og_print.py", "og_jobs.py", "og_clear.py", "og_queue.py", "og_plan.py", "og_media.py", "og_printtest.py", "og_inbox.py", "og_brain.py", "og_worker.py", "og_cloud.py", "launch-hub.bat", "start_ollama.bat",
             "install-autostart.bat", "uninstall-autostart.bat", "drive-watcher.ps1", "get-comfy-models.bat"]
KIT_CHECK_S = 30 * 60
HEARTBEAT_S = 5 * 60
TUNNEL_GRACE_S = 600  # a new quick tunnel's address can take minutes to show up in DNS


def tunnel_alive(url: str, opener=None) -> bool:
    """Ask this machine's own public address for its status from the internet side. A 401 (sign in
    first) means the tunnel reaches this server; a DNS failure, 530 or 502 means it doesn't. Pure-ish + tested."""
    code = tunnel_probe(url, opener)
    return code is not None and (code < 500 or code in (401, 403))


def tunnel_probe(url: str, opener=None) -> int | None:
    """The HTTP status this machine's public address gives, or None when it couldn't be reached at all
    (often only this PC's DNS still caching "not found")."""
    opener = opener or urllib.request.urlopen
    try:
        with opener(urllib.request.Request(f"{url}/og/status", headers={"User-Agent": "og-drive-selfcheck"}),
                    timeout=15) as r:
            return r.status
    except urllib.error.HTTPError as e:
        return e.code
    except Exception:  # noqa: BLE001
        return None


def tunnel_ok_from(code: int | None, dns_status: int) -> bool:
    """Kit 1.9.4: 1.9.3 called the address working whenever public DNS knew the name, even while Cloudflare
    answered 530 (tunnel disconnected). Public DNS only stands in when this PC couldn't connect at all. Pure."""
    if code is not None:
        return code < 500
    return dns_status == 0


TUNNEL_DEAD_S = 30 * 60  # a new address reaches DNS in under 10 minutes; gone for 30 = Cloudflare dropped it


def public_dns_status(url: str, opener=None) -> int:
    """Ask Google's public DNS (not this PC's, which caches "not found") whether the address exists.
    0 = it exists, 3 = no such name (NXDOMAIN), -1 = couldn't ask."""
    opener = opener or urllib.request.urlopen
    host = urlsplit(url).hostname or ""
    try:
        with opener(urllib.request.Request(f"https://dns.google/resolve?name={host}&type=A",
                                           headers={"User-Agent": "og-drive-selfcheck"}), timeout=10) as r:
            return int(json.load(r).get("Status", -1))
    except Exception:  # noqa: BLE001
        return -1


def tunnel_dead_step(dead_since: float | None, now: float, ok: bool, dns_status: int) -> tuple[float | None, bool]:
    """Kit 1.9.3: the address was kept forever even when Cloudflare had dropped it (the Pocket sat on a dead
    address for hours). Replace the tunnel only when public DNS has said "no such name" for TUNNEL_DEAD_S in a
    row and the address doesn't answer: far past the few minutes a new address needs. Pure + tested.
    Returns (new dead_since, replace now)."""
    if ok or dns_status != 3:
        return None, False
    since = dead_since if dead_since is not None else now
    return since, now - since >= TUNNEL_DEAD_S
_running: dict = {"tunnel": None, "server": None}


def version_newer(a: str, b: str) -> bool:
    """Is version a newer than b ("1.10.0" > "1.9.2")?"""
    def parts(v: str) -> list[int]:
        return [int(x) for x in re.findall(r"\d+", v)]
    return parts(a) > parts(b)


def github_auth(url: str, token: str | None) -> dict:
    """Kit 1.9.24: the self-repair GitHub key (og-drive.json github_token) also signs kit downloads from this repo,
    so updates keep arriving if the repo is made private. Only for raw.githubusercontent.com/ogstreamz196/ and
    never logged. Pure + tested."""
    if token and url.startswith("https://raw.githubusercontent.com/ogstreamz196/"):
        return {"Authorization": f"token {token}"}
    return {}


def fetch_bytes(url: str) -> bytes:
    token = str(load_config().get("github_token") or "").strip() or None
    req = urllib.request.Request(url, headers={"User-Agent": "og-drive", "Cache-Control": "no-cache", **github_auth(url, token)})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


_print_lock = threading.Lock()
_print: dict = {"desk": None}


def print_desk(fetch=fetch_bytes):
    """Kit 1.9.9 Print 3D (og_print.py). A computer updating from an older kit only fetched the files that kit
    knew about, so the first use downloads og_print.py itself. None when it can't be had."""
    with _print_lock:
        if _print["desk"] is None:
            try:
                _print["desk"] = kit_module("og_print", fetch).PrintDesk(HERE, ROOT, log)
                _print["desk"].fix_engine, _print["desk"].room = fix_comfy, make_room
            except Exception as e:  # noqa: BLE001
                log(f"Print 3D isn't available: {e}")
        return _print["desk"]


def kit_module(name: str, fetch=fetch_bytes):
    """Load one of the kit's own Python files, downloading it first if this computer doesn't have it yet."""
    path = os.path.join(HERE, name + ".py")
    if not os.path.exists(path):
        data = fetch(KIT_RAW + name + ".py")
        compile(data.decode("utf-8"), name + ".py", "exec")
        with open(path + ".new", "wb") as f:
            f.write(data)
        os.replace(path + ".new", path)
    import importlib.util
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def comfy_call(path: str, body: dict | None = None, timeout: float = 5):
    req = urllib.request.Request(f"http://127.0.0.1:{COMFY_PORT}{path}", method="GET" if body is None else "POST",
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read() or b"{}")


def comfy_progress(pid: str) -> dict:
    with _progress_lock:
        return dict(COMFY_PROGRESS.get(pid) or {})


_book: dict = {"it": None, "retry": 0.0}
_book_lock = threading.Lock()


def job_book(fetch=fetch_bytes):
    """Kit 1.9.18 job history (og_jobs.py). None when it can't be had: renders carry on without it."""
    with _book_lock:
        if _book["it"] is None and time.time() >= _book["retry"]:
            try:
                _book["it"] = kit_module("og_jobs", fetch).JobBook(
                    os.path.join(HERE, "logs"), lan_me, comfy_call, desk=print_desk, log=log, progress=comfy_progress,
                    off=forge_is_off, error_text=comfy_error_text,
                    card=lambda: state["tier"] == "ultra")
            except Exception as e:  # noqa: BLE001
                _book["retry"] = time.time() + 300
                log(f"The job history isn't available: {e}")
        return _book["it"]


_media: dict = {"it": None, "retry": 0.0}
_media_lock = threading.Lock()


def media_desk(fetch=fetch_bytes):
    """Kit 1.9.41 songs and videos (og_media.py). None when it can't be had."""
    with _media_lock:
        if _media["it"] is None and time.time() >= _media["retry"]:
            try:
                mod = kit_module("og_media", fetch)

                def comfy(path, body=None):
                    if path == "/prompt":
                        if forge_is_off():
                            raise OSError("the Forge is off (game mode)")
                        if not port_open(COMFY_PORT):  # like the studio's own calls: ask the keeper to start it
                            threading.Thread(target=comfy_keeper_tick, daemon=True).start()
                            raise OSError("ComfyUI is not running")
                        note_use(COMFY_PORT)
                    return comfy_call(path, body)

                def with_book(do):
                    book = job_book()
                    return do(book) if book else None

                _media["it"] = mod.MediaDesk(
                    HERE, ROOT, log, download=kit_module("og_print", fetch).download, comfy=comfy,
                    gate=lambda: mod.media_ready(beast_on(), forge_is_off(), state["online"], comfy_working()),
                    before=make_room, line=getattr(print_desk(fetch), "line", None),  # prints and films share one line
                    queued=lambda tag, pid: with_book(lambda b: b.queued(tag, pid)),
                    tell=lambda job: with_book(lambda b: b.update(job)),
                    made=lambda sid, f: with_book(lambda b: b.add_file(sid, f)))
            except Exception as e:  # noqa: BLE001
                _media["retry"] = time.time() + 300
                log(f"Songs and videos aren't available: {e}")
        return _media["it"]


def media_status() -> dict | None:
    """For the status and the heartbeat: only what's already loaded, so neither ever waits for a download."""
    try:
        return _media["it"].status() if _media["it"] else None
    except Exception:  # noqa: BLE001
        return None


_print_test: dict = {"it": None}


def print_test_status() -> dict | None:
    try:
        return _print_test["it"].status() if _print_test["it"] else None
    except Exception:  # noqa: BLE001
        return None


def print_test_gate(now: float, docked: bool, forge_off: bool, online: bool, comfy_up: bool, rendering: bool, used: dict,
                    quiet_s: float, gpu_pct: float = 0) -> str:
    """Whether the print test may use the RTX 5080: only when nothing and nobody else needs it. Pure + tested."""
    if not docked:
        return "waiting for the RTX 5080 (beast mode)"
    if forge_off:
        return "waiting: the Forge is off (game mode)"
    if not online:
        return "waiting for the internet"
    if not comfy_up:
        return "waiting for ComfyUI"
    if rendering or now - max(used.get("ollama", 0.0), used.get("comfy", 0.0)) < quiet_s:
        return "waiting until the AI is free"
    if gpu_pct > 15:
        return "waiting: something else (a game?) is using the RTX 5080"
    return "go"


def print_test_loop(cfg: dict) -> None:
    """Kit 1.9.49 (og_printtest.py): five example prints made once while the RTX 5080 is idle. Never on the Intel."""
    if cfg.get("print_test") is False:
        return
    time.sleep(120)
    while not beast_on():
        time.sleep(60)
    mod = None
    while mod is None:
        try:
            mod = kit_module("og_printtest")
        except Exception as e:  # noqa: BLE001
            log(f"The print test isn't available: {e}")
            time.sleep(900)

    def ready() -> None:
        before_engine(COMFY_PORT, "POST", "/prompt")
        note_use(COMFY_PORT)

    mine = {"until": 0.0}                                     # its own last render doesn't count as somebody using the AI

    def gate() -> str:
        used = {**last_use, "comfy": 0.0 if last_use["comfy"] <= mine["until"] else last_use["comfy"]}
        return print_test_gate(time.time(), beast_on(), forge_is_off(), bool(state["online"]), port_open(COMFY_PORT),
                               comfy_working(), used, mod.QUIET_S,
                               max(float((live_stats()["gpu"] or {}).get("gpu_pct", 0)) for _ in range(3) if not time.sleep(1)))

    test = _print_test["it"] = mod.PrintTest(HERE, print_desk, fetch_bytes, gate, ready, forge_is_off, log)
    while not test.finished():
        tried = test.step()
        if tried:
            mine["until"] = max(mine["until"], last_use["comfy"])
            register(load_config())                           # send the result now, not at the next heartbeat
        time.sleep(20 if tried else 60)


def private_inbox_gate(docked: bool, forge_off: bool, online: bool, paired: bool, comfy_up: bool) -> str:
    """Whether the private inbox may take a job. The owner sent it, so it doesn't wait for the AI to be idle. Pure + tested."""
    for ok, why in ((docked, "waiting for the RTX 5080"), (not forge_off, "the Forge is off"), (online, "offline"), (paired, "not paired"),
                    (comfy_up, "waiting for ComfyUI")):
        if not ok:
            return why
    return "go"


def private_inbox_loop(cfg: dict) -> None:
    """Kit 1.9.51 (og_inbox.py): jobs a cloud Claude sent through the Forge's own database. Only where the RTX 5080 docks."""
    time.sleep(30)
    while not beast_on():
        time.sleep(60)
    it = None

    def call(name: str, args: dict):
        c = load_config()
        req = urllib.request.Request(f"{c['supabase_url']}/rest/v1/rpc/{name}", method="POST",
                                     data=json.dumps({"p_key": c["drive_key"], **args}).encode(),
                                     headers={"apikey": c["supabase_key"], "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=90) as r:
            return json.loads(r.read() or b"null")

    def ready() -> None:
        before_engine(COMFY_PORT, "POST", "/prompt")
        note_use(COMFY_PORT)

    while True:
        try:
            if it is None:
                q = kit_module("og_queue")
                it = kit_module("og_inbox").Inbox(
                    HERE, print_desk, media_desk, job_book, q.clean_private, q.film_body, call,
                    lambda: private_inbox_gate(beast_on(), forge_is_off(), bool(state["online"]), bool(load_config().get("drive_key")), port_open(COMFY_PORT)),
                    ready, forge_is_off, log)
            it.step()
        except Exception as e:  # noqa: BLE001
            log(f"Private inbox: {type(e).__name__}")
            time.sleep(120)
        time.sleep(30)


def media_loop() -> None:
    """The song and video models, and any film a restart cut off. Only where the RTX 5080 docks (never the Intel)."""
    while not beast_on():
        time.sleep(60)
    while True:
        desk = media_desk()
        if desk:
            desk.loop()
        time.sleep(300)


_planner: dict = {"it": None, "retry": 0.0}


def planner(fetch=fetch_bytes):
    """Kit 1.9.32 planner (og_plan.py): Claude decides how to handle a Create idea. None when it can't be had."""
    with _inbox_lock:
        if _planner["it"] is None and time.time() >= _planner["retry"]:
            try:
                _planner["it"] = kit_module("og_plan", fetch).Planner(log=log)
            except Exception as e:  # noqa: BLE001
                _planner["retry"] = time.time() + 300
                log(f"The planner isn't available: {e}")
        return _planner["it"]


def claude_usage() -> dict | None:
    """Kit 1.9.33: how much of the Claude plan is left ({left, window, resets_at, warn}), or None."""
    try:
        p = planner()
        return p.usage_now() if p and p.ready() else None
    except Exception:  # noqa: BLE001
        return None


def planner_ready() -> bool:
    try:
        p = planner()
        return bool(p and p.ready())
    except Exception:  # noqa: BLE001
        return False


_inbox: dict = {"it": None, "retry": 0.0}
_inbox_lock = threading.Lock()


def job_queue(fetch=fetch_bytes):
    """Kit 1.9.31 job inbox (og_queue.py): GPU jobs wait here for the RTX 5080. None when it can't be had."""
    with _inbox_lock:
        if _inbox["it"] is None and time.time() >= _inbox["retry"]:
            try:
                _inbox["it"] = kit_module("og_queue", fetch).JobQueue(os.path.join(HERE, "logs"), log=log, me=lan_me())
            except Exception as e:  # noqa: BLE001
                _inbox["retry"] = time.time() + 300
                log(f"The job inbox isn't available: {e}")
        return _inbox["it"]


def inbox_ready(st: dict) -> str:
    """'ready', 'start' (docked, ComfyUI not up yet) or '' for another machine's /og/status. Pure + tested."""
    if not isinstance(st, dict) or st.get("tier") != "ultra" or st.get("forge_off"):
        return ""
    return "ready" if (st.get("services") or {}).get("comfyui") else "start"


# ── one brain across both PCs (docs/INTERFACE_CONTRACT.md, og_brain.py + og_worker.py) ──
BRAIN_EVERY_S = 5
WORKER_CPU_MAX = 60       # % of the whole processor: above this somebody else is working (the signal engine, the owner)
WORKER_ENGINE_QUIET_S = 15  # after the signal engine's model last answered
_parts: dict = {}
_parts_lock = threading.Lock()
_dock_now = threading.Event()  # the brain saw the card come or go: dock_loop looks at once


def kit_part(name: str, make):
    """One object from a kit file, made once and tried again every 5 minutes when it can't be had. None meanwhile."""
    with _parts_lock:
        p = _parts.setdefault(name, {"it": None, "retry": 0.0})
        if p["it"] is None and time.time() >= p["retry"]:
            try:
                p["it"] = make(kit_module(name))
            except Exception as e:  # noqa: BLE001
                p["retry"] = time.time() + 300
                log(f"{name} isn't available: {e}")
        return p["it"]


def brain():
    return kit_part("og_brain", lambda m: m.Brain(lan_me(), log=log))


def part_view(name: str) -> dict | None:
    """A part's own view for /og/status, when it's running."""
    it = (_parts.get(name) or {}).get("it")
    return it.view() if it else None


def card_here(run=subprocess.run) -> bool | None:
    """Is the RTX 5080 docked right now? None when nvidia-smi didn't answer (busy card): keep what was known. Tested."""
    smi = find_exe("nvidia-smi", r"C:\Windows\System32\nvidia-smi.exe")
    if not smi:
        return False
    try:
        r = run([smi, "--query-gpu=name,memory.total,driver_version", "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=8, creationflags=0x08000000 if IS_WIN else 0)
    except Exception:  # noqa: BLE001
        return None
    return choose_tier(parse_nvidia_smi(r.stdout or "")) == "ultra"


def brain_step() -> dict | None:
    """Who's in charge, from what's true now. Also called when a hello changes something."""
    b = brain()
    return b.update(state["tier"] == "ultra" if state.get("docked") is None else state["docked"], forge_is_off(), lan_live()) if b else None


def brain_loop() -> None:
    """Every 5 s. The dock is looked at here too, so an undock is noticed in seconds; not while the owner plays."""
    while True:
        try:
            if lan_me() == "pocket" and not forge_is_off():
                seen = card_here()
                if seen is not None:
                    state["docked"] = seen
                    if seen != (state["tier"] == "ultra"):
                        _dock_now.set()
            brain_step()
        except Exception as e:  # noqa: BLE001
            log(f"One brain: {type(e).__name__}")
        time.sleep(BRAIN_EVERY_S)


def engine_thinking() -> bool:
    """Should the Intel's small jobs wait? The signal engine always goes first."""
    if forge_is_off():
        return True
    now = time.time()
    if now - ollama_model_used(now, (engine_live() or {}).get("ai")) < WORKER_ENGINE_QUIET_S:
        return True
    a = _cpu_times()
    time.sleep(0.5)
    b = _cpu_times()
    return bool(a and b and b[1] > a[1] and 100 * (1 - (b[0] - a[0]) / (b[1] - a[1])) > WORKER_CPU_MAX)


def ollama_model_used(now: float, ai) -> float:
    """When the signal engine's own model last answered, 0 when unknown."""
    model = ai.get("model") if isinstance(ai, dict) else None
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/ps", timeout=5) as r:
            ends = [str(m.get("expires_at", "")) for m in json.load(r).get("models", []) if model and m.get("name") == model]
        import datetime
        at = datetime.datetime.fromisoformat(re.sub(r"\.\d+", "", ends[0]).replace("Z", "+00:00")).timestamp() - 86400
        return at if 0 <= now - at < 86400 else 0.0
    except Exception:  # noqa: BLE001
        return 0.0


def worker_models() -> list[str]:
    with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
        return [str(m.get("name")) for m in json.load(r).get("models", []) if m.get("name")]


def worker_ask(model: str, messages: list, max_tokens: int, schema) -> str:
    """One small answer. Half the processor and gone from memory after 5 minutes: the signal engine's model stays loaded."""
    body = {"model": model, "messages": messages, "stream": False, "keep_alive": "5m",
            "options": {"num_predict": max_tokens, "num_ctx": 8192, "num_thread": max(2, (os.cpu_count() or 8) // 2)}}
    if model.startswith("qwen3"):
        body["think"] = False
    if schema:
        body["format"] = schema
    req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/chat", data=json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        return str((json.load(r).get("message") or {}).get("content") or "")


def worker():
    """The small jobs, on the Intel only (it never has the RTX 5080)."""
    if lan_me() != "intel":
        return None
    return kit_part("og_worker", lambda m: m.Worker(worker_ask, engine_thinking, worker_models, log=log))


def cloud():
    """Claude and ChatGPT on the owner's own plans (og_cloud.py; never anything that costs extra). It uses og_plan.py too."""
    return kit_part("og_cloud", lambda m: m.Cloud(log=log)) if planner() else None


def cloud_view() -> dict | None:
    c = cloud()
    return c.status() if c else None


SIGN_IN_BATS = {"claude": "SIGN IN TO CLAUDE.bat", "chatgpt": "SIGN IN TO CHATGPT.bat"}


def sign_in_files(desk: str, view: dict, text) -> list[str]:
    """Put a one-click sign-in file on the desktop for each AI that isn't signed in with a plan here, and take ours away once it
    is. Returns the names written now. Tested."""
    new = []
    for who, name in SIGN_IN_BATS.items():
        path, v = os.path.join(desk, name), view.get(who) or {}
        if v.get("ready"):
            if os.path.exists(path):
                os.remove(path)
        elif not os.path.exists(path) and re.search("sign-in file", str(v.get("note"))):
            with open(path, "w", encoding="ascii", newline="\r\n") as f:
                f.write(text(who))
            new.append(name)
    return new


def sign_in_loop() -> None:
    """Every 5 minutes, on Windows: the sign-in files, until each AI is signed in on this PC."""
    while True:
        time.sleep(60)
        try:
            view = cloud_view()
            if view and not forge_is_off():
                r = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                                   capture_output=True, text=True, timeout=30, creationflags=0x08000000)
                desk = r.stdout.strip()
                for name in sign_in_files(desk, view, kit_module("og_cloud").sign_in_bat) if os.path.isdir(desk) else []:
                    log(f"On this desktop: {name}. Run it once to use the plan you already have.")
        except Exception as e:  # noqa: BLE001
            log(f"Sign-in files: {type(e).__name__}")
        time.sleep(240)


def worker_loop() -> None:
    while True:
        try:
            w = worker()
            if w and w.view()["waiting"]:
                w.tick()
        except Exception as e:  # noqa: BLE001
            log(f"Small jobs: {type(e).__name__}")
        time.sleep(1 if lan_me() == "intel" else 60)


def inbox_gpu() -> str | None:
    """The machine on the home Wi-Fi that can take a GPU job now (docked, Forge on, ComfyUI up), or None.
    A docked machine whose ComfyUI is down is asked for it, so its keeper starts it."""
    trust = lan_load()["trust"]
    for peer in lan_live():
        key = trust.get(peer["id"])
        if not key:
            continue
        try:
            conn, r = lan_request(peer, key, "GET", "/og/status", None, timeout=10)
            st = json.loads(r.read() or b"{}") if r.status == 200 else {}
            conn.close()
        except (OSError, ValueError):
            continue
        ready = inbox_ready(st)
        if ready == "ready":
            return peer["id"]
        if ready == "start":
            try:
                conn, r = lan_request(peer, key, "GET", "/comfy/queue", None, timeout=10)
                r.read()
                conn.close()
            except OSError:
                pass
    return None


def inbox_send(job: dict, pid: str) -> str:
    """Hand one waiting job to the machine with the RTX 5080, this one included: its photos into ComfyUI, then the job
    itself (print, video or picture). `request` in the body makes sure each start happens once."""
    import base64
    q = kit_module("og_queue")
    here = pid == lan_me()
    # This machine takes its own jobs through its own signed door, so every kind has one way in.
    peer = {"ip": "127.0.0.1", "port": LAN_PORT} if here else lan_peer(pid)
    key = lan_load()["key"] if here else lan_load()["trust"].get(pid)
    if not peer or not key:
        raise RuntimeError(f"{pid} left the home Wi-Fi")
    for p in job.get("photos") or []:
        body, ctype = q.multipart(p["name"], base64.b64decode(p["png"]))
        conn, r = lan_request(peer, key, "POST", "/comfy/upload/image", body, timeout=180, ctype=ctype)
        r.read()
        conn.close()
        if r.status != 200:
            raise RuntimeError(f"a photo didn't upload ({r.status})")
    path, body = q.start_body(job)
    conn, r = lan_request(peer, key, "POST", path, json.dumps(body).encode(), timeout=120)
    said = r.read()
    conn.close()
    try:
        answer = json.loads(said or b"{}")
    except ValueError:
        answer = {}
    return q.read_answer(job, r.status, answer)


def card_for_jobs() -> str | None:
    """Where the next waiting job goes: this PC when the RTX 5080 is docked here, else the docked one on the home Wi-Fi."""
    if state["tier"] == "ultra" and not forge_is_off():
        if port_open(COMFY_PORT):
            return lan_me()
        threading.Thread(target=comfy_keeper_tick, daemon=True).start()
        return None
    return inbox_gpu()


def hands_out_jobs() -> bool:
    """The PC in charge hands out the jobs. A Pocket on an older kit has no shared list, so the Intel still does it for that one."""
    b = brain()
    if b is None or lan_me() == "intel" and any(p["id"] == "pocket" and p["leader"] is None for p in lan_live()):
        return lan_me() == "intel"
    return b.view()["leads"]


def share_queue(q) -> None:
    """Give the other PC what changed in the job list (docs/INTERFACE_CONTRACT.md, part B)."""
    trust = lan_load()["trust"]
    for p in lan_live():
        items = q.news(p["id"]) if p["leader"] and trust.get(p["id"]) else []  # no `leader`: an older kit, without this list
        if items:
            conn, r = lan_request(p, trust[p["id"]], "POST", "/og/queue", json.dumps({"copy": items}).encode(), timeout=180)
            r.read()
            conn.close()
            if r.status == 200:
                q.told(p["id"], items)


def queue_step(q) -> None:
    """The PC in charge: note which jobs ended (one cut off by undocking goes back in line), then hand out the next."""
    book = job_book()
    if book is None:
        return
    for j in q.running():
        out, err = book.outcome(j["follow"], j.get("sent_at"))
        if out:
            q.settle(j["id"], out, err, request=j["request"])
    follow_of = kit_module("og_queue").follow_of
    q.tick(card_for_jobs, inbox_send, known=lambda j: book.outcome(follow_of(j)))


VIDEO_PULL_EVERY_S = 600
_video_pull = {"at": 0.0}
VIDEO_ANSWER_AGAIN_S = 24 * 3600  # GitHub refused the answer (the key may not write to issues): the next try
_video_quiet: dict[int, float] = {}
FORGE_REPO = "ogstreamz196/OG-BOT-AI-FORGE"


def github_api(method: str, path: str, token: str, body: dict | None = None):
    req = urllib.request.Request(f"https://api.github.com/repos/{FORGE_REPO}{path}", method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                                          "User-Agent": "og-forge-kit", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read() or b"null")


def video_pull(q, token: str | None, api=None, fetch=None) -> int:
    """Kit 1.9.50: the owner's open `forge-video` issues become queued videos (Intel only, every 10 minutes). Each is
    answered and closed, so it's taken once. Returns how many were queued."""
    if not token:
        return 0
    mod = kit_module("og_queue")
    api = api or (lambda m, p, b=None: github_api(m, p, token, b))
    owner = FORGE_REPO.split("/")[0]
    added = 0
    for issue in api("GET", f"/issues?labels={mod.VIDEO_LABEL}&state=open&per_page=20") or []:
        path = mod.video_from_issue(issue, owner)
        if not path:
            continue
        n = int(issue["number"])
        if time.time() < _video_quiet.get(n, 0.0) and q.has_source(f"gh-{n}"):
            continue  # it's queued already; only the answer on GitHub was refused
        ref = mod.video_ref(issue)
        get = fetch or (lambda p, _r=ref: fetch_bytes(f"https://raw.githubusercontent.com/{FORGE_REPO}/{_r}/{p}"))
        if q.has_source(f"gh-{n}"):
            said, code = None, 200
        else:
            try:
                bundle = json.loads(get(path))
            except Exception as e:  # noqa: BLE001
                bundle, said = None, f"job.json couldn't be read ({type(e).__name__})"
            body, err = mod.video_job(bundle, path.rsplit("/", 1)[0], get, n) if bundle is not None else (None, said)
            code, said = (q.add(body) if body else (400, {"error": err}))
            if code == 200:
                added += 1
        text = ("QUEUED: the Intel has this video in its job inbox. It's made on the RTX 5080 once it's docked and shows in Jobs."
                if code == 200 else f"REFUSED: {(said or {}).get('error') if isinstance(said, dict) else said}")
        try:
            api("POST", f"/issues/{n}/comments", {"body": text})
            api("PATCH", f"/issues/{n}", {"state": "closed"})
        except Exception as e:  # noqa: BLE001
            _video_quiet[n] = time.time() + VIDEO_ANSWER_AGAIN_S
            log(f"Video inbox: GitHub didn't take the answer on issue #{n} ({getattr(e, 'code', type(e).__name__)}). The video itself isn't affected.")
    if added:
        log(f"Video inbox: {added} video job(s) from GitHub")
    return added


def inbox_loop() -> None:
    """Every 6 s: keep the job list the same on both PCs; the one in charge hands the next job to the RTX 5080 once it's ready.
    On the Intel, every 10 minutes: the owner's `forge-video` GitHub issues join the queue (kit 1.9.50)."""
    while True:
        time.sleep(6)
        try:
            if (machine_id(state["hardware"]) == "intel" and not forge_is_off()
                    and time.time() - _video_pull["at"] >= VIDEO_PULL_EVERY_S):
                _video_pull["at"] = time.time()
                token = str(load_config().get("github_token") or "").strip() or None
                q = job_queue() if token else None
                if q:
                    video_pull(q, token)
            q = job_queue()
            if q and hands_out_jobs():
                queue_step(q)
            if q:
                share_queue(q)
        except Exception as e:  # noqa: BLE001
            log(f"Job inbox: {e}")


_shelf: dict = {"it": None, "retry": 0.0}


def chat_shelf(fetch=fetch_bytes):
    """Kit 1.9.22 chat history (og_jobs.py). None when it can't be had."""
    with _book_lock:
        if _shelf["it"] is None and time.time() >= _shelf["retry"]:
            try:
                _shelf["it"] = kit_module("og_jobs", fetch).ChatShelf(os.path.join(HERE, "logs"))
            except Exception as e:  # noqa: BLE001
                _shelf["retry"] = time.time() + 300
                log(f"The chat history isn't available: {type(e).__name__}")
        return _shelf["it"]


def jobs_loop() -> None:
    """Follow every job to its end and keep the other computer's copy up to date (home Wi-Fi)."""
    while True:
        time.sleep(4)
        try:
            book = job_book()
            busy = bool(book and book.tick())
            for p in lan_live() if book else []:
                key = lan_load()["trust"].get(p["id"])
                items = book.news(p["id"]) if key else []
                if items:
                    conn, r = lan_request(p, key, "POST", "/og/jobs", json.dumps({"copy": items}).encode())
                    r.read()
                    conn.close()
                    if r.status == 200:
                        book.told(p["id"], items)
            if not busy:
                time.sleep(6)
        except Exception as e:  # noqa: BLE001
            log(f"Job history: {type(e).__name__}")
            time.sleep(30)


def print_resume() -> None:
    """A Print 3D download cut off by a restart (a kit update, the laptop sleeping) carries on by itself."""
    time.sleep(20)
    if state["tier"] != "ultra" or forge_is_off():
        return
    desk = print_desk()
    if desk and desk.unfinished():
        log("Print 3D: carrying on with the model download")
        desk.start_setup()


def kit_must_wait() -> bool:
    """A print or a render is going. Only looks at a print desk that's already loaded."""
    desk = _print["desk"]
    return comfy_working() or bool(desk and desk.busy())


def check_kit_update(fetch=fetch_bytes, restart=True) -> dict:
    """Download the newest kit from the app's public repo when it's newer, check it, swap it in
    and restart. Ollama, ComfyUI and your pairing file are left alone."""
    state["kit_checked_at"] = int(time.time())
    try:
        server = fetch(KIT_RAW + "og-drive-server.py")
        m = re.search(r'^VERSION = "([\d.]+)"', server.decode("utf-8"), re.M)
        if not m:
            return {"ok": False, "error": "no version in the published kit"}
        latest = m.group(1)
        state["kit_latest"] = latest
        if not version_newer(latest, VERSION):
            return {"ok": True, "latest": latest, "updated": False}
        files = {"og-drive-server.py": server}
        for name in KIT_FILES[1:]:
            try:
                files[name] = fetch(KIT_RAW + name)
            except Exception:  # noqa: BLE001
                pass  # keep the old copy of that one
        for name, data in files.items():
            if name.endswith(".py"):
                compile(data.decode("utf-8"), name, "exec")  # never swap in a broken file
        for name, data in files.items():
            path = os.path.join(HERE, name)
            if os.path.exists(path):
                shutil.copyfile(path, path + ".bak")
            with open(path + ".new", "wb") as f:
                f.write(data)
            os.replace(path + ".new", path)
        if "drive-watcher.ps1" in files:
            refresh_watcher(files["drive-watcher.ps1"])
        log(f"Kit updated {VERSION} -> {latest}: restarting the drive server (engines keep running)")
        if restart:
            threading.Timer(2, restart_self).start()
        return {"ok": True, "latest": latest, "updated": True}
    except Exception as e:  # noqa: BLE001
        log(f"Kit update check failed: {e}")
        return {"ok": False, "error": str(e)}


def refresh_watcher(data: bytes, dest_dir: str | None = None) -> bool:
    """The autostart watcher runs from a copy in %LOCALAPPDATA%\\OG-BOT: update that copy and swap
    the running watcher for it, so watcher changes need no setup either. True when it changed."""
    dest_dir = dest_dir or os.path.join(os.environ.get("LOCALAPPDATA", ""), "OG-BOT")
    dest = os.path.join(dest_dir, "drive-watcher.ps1")
    try:
        if not os.path.exists(dest):
            return False  # autostart isn't installed on this computer
        with open(dest, "rb") as f:
            if f.read() == data:
                return False
        with open(dest + ".new", "wb") as f:
            f.write(data)
        os.replace(dest + ".new", dest)
    except OSError as e:
        log(f"Couldn't update the drive watcher: {e}")
        return False
    if IS_WIN:
        vbs = os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs",
                           "Startup", "og-bot-drive-watcher.vbs")
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'powershell*' -and "
                        "$_.CommandLine -and $_.CommandLine.Contains('drive-watcher.ps1') } | "
                        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=30, creationflags=0x08000000)
        if os.path.exists(vbs):
            subprocess.Popen(["wscript.exe", vbs], creationflags=0x08000000)
    log("Drive watcher updated")
    return True


def restart_self() -> None:
    """Start the new drive server and step aside. Never waits for open connections: kit 1.8.1/1.8.2
    waited for the studio window's keep-alive connections to end, which never happens, so the
    machine went offline after updating. The new server retries the port until this one is gone."""
    try:
        # The tunnel keeps running: the new server reuses it (same address, no DNS wait).
        for name in ("server", "lan"):
            s = _running.get(name)
            if s:
                try:
                    s.socket.close()  # free the port now; open connections die with this process
                except OSError:
                    pass
    finally:
        me = os.path.join(HERE, "og-drive-server.py")
        try:
            if IS_WIN:
                subprocess.Popen(["cmd", "/c", "start", "OG-BOT drive server", "/min", sys.executable, me], cwd=HERE)
            else:
                subprocess.Popen([sys.executable, me], cwd=HERE)
        finally:
            os._exit(0)


# ── 5b. Forge ON / OFF (kit 1.9.8) ─────────────────────────────────────────────
# The owner, 2026-12-17: "does closing the server on my laptop automatically free up my laptop ready for me to start
# gaming?" (it didn't: the watcher restarted it and Ollama kept its model in memory), then "Build both" and "add 2
# switch which is forge on n off on desktop". Forge OFF unloads every model, stops Ollama and ComfyUI, puts the power
# plan back to Balanced and stops anything starting them again. The drive server itself stays up as a tiny relay so
# the studio can use the Intel PC over the home Wi-Fi (and the phone can turn the Forge back on). It stays off until
# FORGE ON (desktop, studio or phone) or the next restart of the computer.
FORGE_OFF_NAME = "forge-off"


def forge_flag() -> str:
    base = os.path.join(os.environ.get("LOCALAPPDATA", ""), "OG-BOT") if IS_WIN else os.path.join(HERE, "logs")
    return os.path.join(base, FORGE_OFF_NAME)


def forge_off_active(written_at: float | None) -> bool:
    """Kit 1.9.25: Forge OFF holds until FORGE ON, through restarts too (the owner's directive, 2026-12-24).
    Pure + tested."""
    return written_at is not None


def forge_is_off() -> bool:
    try:
        with open(forge_flag(), encoding="utf-8") as f:
            written = float(f.read().strip() or 0)
    except (OSError, ValueError):
        return False
    return forge_off_active(written)


def stop_comfy() -> None:
    if not IS_WIN:
        return
    subprocess.run(["powershell", "-NoProfile", "-Command",
                    "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and "
                    f"$_.CommandLine.Contains('main.py') -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith('{ROOT.replace(chr(39), chr(39) * 2)}') }} | "
                    "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                   capture_output=True, timeout=60, creationflags=0x08000000)


FORGE_STATES = ("OFF", "STARTING", "READY", "BUSY", "STOPPING", "DEGRADED", "ERROR")
_forge_lock = threading.Lock()


def forge_state_of(off: bool, phase: str | None, error: str | None, ollama_up: bool, comfy_wanted: bool,
                   comfy_up: bool, busy: bool) -> str:
    """Kit 1.9.25: this computer's Forge in one word (FORGE_STATES). Pure + tested."""
    if phase == "stopping":
        return "STOPPING"
    if off:
        return "OFF"
    if phase == "starting":
        return "STARTING"
    if error:
        return "ERROR"
    if not ollama_up or (comfy_wanted and not comfy_up):
        return "DEGRADED"
    return "BUSY" if busy else "READY"


def forge_state() -> str:
    ollama_up = port_open(OLLAMA_PORT)
    comfy_wanted = state["tier"] == "ultra" and comfy_installed()
    comfy_up = port_open(COMFY_PORT)
    desk = _print["desk"]
    busy = (time.time() - last_use["ollama"] < 30 or (comfy_up and comfy_working()) or bool(desk and desk.busy()))
    return forge_state_of(forge_is_off(), state.get("forge_phase"), state.get("forge_error"), ollama_up,
                          comfy_wanted, comfy_up, busy)


def kit_engines_left(run=subprocess.run, win: bool = IS_WIN) -> list[str]:
    """After FORGE OFF: the kit's own engines still running (never the signal engine's Ollama). Tested."""
    left = []
    if win:
        root = ROOT.replace(chr(39), chr(39) * 2)
        try:
            ollama = kit_ollama_test(ROOT, ollama_pid())
            p = run(["powershell", "-NoProfile", "-Command",
                     f"Get-CimInstance Win32_Process | Where-Object {{ ({ollama}) -or ($_.CommandLine -and $_.CommandLine.Contains('main.py') "
                     f"-and $_.ExecutablePath -and $_.ExecutablePath.StartsWith('{root}')) }} | ForEach-Object {{ $_.Name }}"],
                    capture_output=True, text=True, timeout=30, creationflags=0x08000000)
            left += [n.strip().lower() for n in str(p.stdout or "").splitlines() if n.strip()]
        except Exception:  # noqa: BLE001
            pass
    if port_open(COMFY_PORT) and not any("python" in n for n in left):
        left.append("comfyui (port 8188)")
    return left


def set_forge(on: bool) -> dict:
    """Switch the Forge's AI on this computer on or off (game mode). One switch at a time."""
    with _forge_lock:
        try:
            return _set_forge(on)
        except Exception as e:  # noqa: BLE001
            state["forge_phase"] = None
            state["forge_error"] = f"{type(e).__name__}: {e}"[:200]
            log(f"Forge {'ON' if on else 'OFF'} went wrong: {state['forge_error']}")
            return {"ok": False, "on": not forge_is_off(), "state": "ERROR", "error": state["forge_error"]}


def _set_forge(on: bool) -> dict:
    state["forge_error"] = None
    if not on:
        state["forge_phase"] = "stopping"
        os.makedirs(os.path.dirname(forge_flag()), exist_ok=True)
        with open(forge_flag(), "w", encoding="utf-8") as f:
            f.write(str(int(time.time())))
        # Kit 1.9.28: only the kit's own Ollama is touched. When the OG SIGNAL ENGINE is thinking with it, it keeps
        # running with the engine's model loaded (everything else is unloaded), so FORGE OFF never stops the signals.
        owns = kit_owns_ollama_port()  # False: another Ollama has the port, so its models are left alone
        engine_model = engine_shared_model(engine_live()) if owns is not False else None
        if owns is not False:
            try:
                free_ollama_vram("game mode", keep=(engine_model,) if engine_model else ())
            except Exception:  # noqa: BLE001
                pass
        left: list[str] = []
        for _ in range(2):  # stop, check, and try once more if something held on
            if not engine_model:
                restart_ollama(state["tier"])  # only the kit's Ollama; every other Ollama keeps running
            stop_comfy()
            for _ in range(10):
                left = [n for n in kit_engines_left() if not (engine_model and n.startswith("ollama"))]
                if not left:
                    break
                time.sleep(1)
            if not left:
                break
        state["gpu_owner"] = None
        set_power("handheld")
        state["forge_phase"] = None
        if left:
            log(f"Forge OFF: still running after two tries: {', '.join(left)}. Restart the PC to free them.")
        elif engine_model:
            log(f"Forge OFF: AI stopped, except {engine_model} for the OG SIGNAL ENGINE (it shares this Ollama).")
        else:
            log("Forge OFF: AI stopped and memory freed (checked). Ready for gaming. FORGE ON (desktop) turns it back on.")
        return {"ok": not left, "on": False, "state": "OFF", "released": not left, "still_running": left,
                "kept_for_signal_engine": engine_model}
    state["forge_phase"] = "starting"
    try:
        os.remove(forge_flag())
    except OSError:
        pass
    try:
        state["hardware"] = scan_hardware(quiet=True)
        state["tier"] = state["hardware"]["tier"]
    except Exception:  # noqa: BLE001
        pass
    set_power(state["tier"])
    start_engines(state["tier"])
    share_ai_if_docked(state["tier"])
    threading.Thread(target=forge_warm_up, daemon=True).start()
    log("Forge ON: AI starting")
    return {"ok": True, "on": True, "state": "STARTING"}


def forge_warm_up() -> None:
    """After FORGE ON: STARTING until the warm-up is done (about 90 s at most), then the normal states."""
    try:
        warm_up()
    finally:
        if state.get("forge_phase") == "starting":
            state["forge_phase"] = None


def notify(text: str, title: str = "OFFLINE FORGE", seconds: int = 4) -> None:
    """A small box that closes by itself (the desktop switches have no window)."""
    if not IS_WIN:
        print(text)
        return
    try:
        ctypes.windll.user32.MessageBoxTimeoutW(0, text, title, 0x40 | 0x40000, 0, seconds * 1000)
    except Exception:  # noqa: BLE001
        pass


def forge_message(on: bool, r: dict | None) -> str:
    """What the desktop switch says, from what really happened (kit 1.9.28: it used to say "memory freed" whatever
    happened). Pure + tested."""
    if not isinstance(r, dict):
        return ("FORGE " + ("ON" if on else "OFF") + ": the drive server is still working on it. "
                "Check Settings → Machines in a minute.")
    if r.get("state") == "ERROR" or r.get("error"):
        return f"FORGE {'ON' if on else 'OFF'} went wrong: {str(r.get('error') or 'unknown error')[:160]}"
    if on:
        return "Forge ON: the AI is starting (about a minute)."
    left = [str(n) for n in r.get("still_running") or []]
    if left or r.get("released") is False:
        return ("Forge OFF: the AI is switched off, but these are still running: " + (", ".join(left) or "unknown")
                + ".\nRestart the PC to free the memory before gaming.")
    kept = r.get("kept_for_signal_engine")
    if kept:
        return (f"Forge OFF: AI stopped. {kept} stays loaded for the OG SIGNAL ENGINE (it shares this AI).\n"
                "Everything else is freed.")
    return "Forge OFF: AI stopped and memory freed (checked). Ready for gaming.\nThe Intel PC still does the AI over your home Wi-Fi."


def forge_cli(on: bool) -> None:
    """FORGE ON / FORGE OFF on the desktop: ask the running drive server, else (only when none is running) do it here."""
    r: dict | None = None
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{PORT}/og/forge", method="POST",
                                     data=json.dumps({"on": on}).encode(), headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=300) as resp:
            r = json.loads(resp.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            r = json.loads(e.read() or b"{}")
        except ValueError:
            r = {"state": "ERROR", "error": f"the drive server said {e.code}"}
    except (urllib.error.URLError, ConnectionError) as e:
        reason = getattr(e, "reason", e)
        if not isinstance(reason, ConnectionRefusedError) and not isinstance(e, ConnectionRefusedError):
            r = None  # slow or cut off: the server is still switching. Never run a second switch alongside it.
        elif on:
            try:
                os.remove(forge_flag())
            except OSError:
                pass
            launcher = os.path.join(HERE, "launch-hub.bat")
            if IS_WIN and os.path.exists(launcher):
                subprocess.Popen(["cmd", "/c", "start", "OG-BOT", "/min", launcher, "auto"], cwd=HERE,
                                 creationflags=0x08000000)
            r = {"ok": True, "on": True, "state": "STARTING"}
        else:
            state["hardware"] = {}
            r = set_forge(False)  # no drive server running: switch off here
    except (TimeoutError, ValueError, OSError):
        r = None
    notify(forge_message(on, r), seconds=8)


# Old things on the Pocket 4 (the owner, 2026-12-17: "get rid of all old stuff on pocket 4"): the first setup's desktop
# .bat files (AI OFF never really stopped anything: the watcher started it again) and its own copy of the kit, plus
# Ollama's own start-with-Windows link. Everything runs from the home (<games drive>\OFFLINE FORGE\OG BOT) now.
OLD_DESKTOP = ["OG BOT AI MODE.bat", "OG BOT AI OFF.bat"]

SWITCHES_PS = r"""$ErrorActionPreference = 'SilentlyContinue'
$desks = @([Environment]::GetFolderPath('Desktop'), (Join-Path $env:USERPROFILE 'Desktop')) | Select-Object -Unique
foreach ($d in $desks) { foreach ($n in @(@OLD@)) { Remove-Item -LiteralPath (Join-Path $d $n) -Force } }
Remove-Item -LiteralPath (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\Ollama.lnk') -Force
$w = New-Object -ComObject WScript.Shell
$d = [Environment]::GetFolderPath('Desktop')
foreach ($s in @(@('FORGE ON', 'on', 'imageres.dll,101'), @('FORGE OFF', 'off', 'shell32.dll,27'))) {
  $l = $w.CreateShortcut((Join-Path $d ($s[0] + '.lnk')))
  $l.TargetPath = '@PYW@'
  $l.Arguments = '"@ME@" --forge ' + $s[1]
  $l.WorkingDirectory = '@HERE@'
  $l.IconLocation = $env:SystemRoot + '\System32\' + $s[2]
  $l.Description = 'OFFLINE FORGE ' + $s[1]
  $l.Save()
}
"""


def switches_script(pyw: str, me: str, here: str) -> str:
    """PowerShell that tidies the old desktop icons and makes FORGE ON / FORGE OFF. Pure + tested."""
    q = lambda s: s.replace("'", "''")  # noqa: E731
    old = ", ".join(f"'{q(n)}'" for n in OLD_DESKTOP)
    return (SWITCHES_PS.replace("@OLD@", old).replace("@PYW@", q(pyw)).replace("@ME@", q(me))
            .replace("@HERE@", q(here)))


def old_local_kit(home_root: str) -> str | None:
    """The first setup's own copy of the kit (option T), when the Pocket runs from its home instead. Pure + tested."""
    old = os.path.join(os.environ.get("LOCALAPPDATA", ""), "OG-BOT", "OFFLINE AI")
    if not os.environ.get("LOCALAPPDATA") or os.path.normcase(os.path.abspath(old)) == os.path.normcase(os.path.abspath(home_root)):
        return None
    return old


def folder_size(path: str) -> int:
    total = 0
    for dirpath, _, files in os.walk(path):
        for n in files:
            try:
                total += os.path.getsize(os.path.join(dirpath, n))
            except OSError:
                pass
    return total


def home_has_models(root: str) -> bool:
    return os.path.isdir(os.path.join(root, "ollama", "models", "manifests", "registry.ollama.ai"))


def old_stuff(root: str) -> list[str]:
    """Folders left from before the Pocket ran from its home: the first setup's kit, and the default Ollama
    model folder (the home keeps its own models), only once the home has its models. Pure-ish + tested."""
    out = []
    kit = old_local_kit(root)
    if kit and os.path.isdir(kit):
        out.append(kit)
    default_models = os.path.join(os.environ.get("USERPROFILE", ""), ".ollama", "models")
    if (os.environ.get("USERPROFILE") and home_has_models(root) and os.path.isdir(default_models)
            and os.path.normcase(os.path.abspath(default_models)) != os.path.normcase(os.path.abspath(os.path.join(root, "ollama", "models")))):
        out.append(default_models)
    return out


def pocket_tidy() -> None:
    """Once per kit version on the Pocket 4 home: FORGE ON/OFF on the desktop, old stuff removed."""
    if not IS_WIN or machine_id(state["hardware"]) != "pocket" or not is_home_root():
        return
    marker = os.path.join(HERE, "logs", f"tidy-{VERSION}")
    if os.path.exists(marker):
        return
    time.sleep(30)
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    if not os.path.exists(pyw):
        pyw = sys.executable
    try:
        subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
                        switches_script(pyw, os.path.join(HERE, "og-drive-server.py"), HERE)],
                       capture_output=True, timeout=120, creationflags=0x08000000)
        log("Desktop: FORGE ON and FORGE OFF switches added; old OG BOT icons removed")
    except Exception as e:  # noqa: BLE001
        log(f"Desktop switches skipped: {e}")
    for old in old_stuff(ROOT):
        size = folder_size(old)
        shutil.rmtree(old, ignore_errors=True)
        log(f"Removed old OG BOT files ({old}, {size / 1024**3:.1f} GB freed)")
    os.makedirs(os.path.dirname(marker), exist_ok=True)
    with open(marker, "w", encoding="utf-8") as f:
        f.write(str(int(time.time())))


# The separate Ollama app on the Pocket's C: (kit 1.9.14; the owner, 2026-12-22: "Yes remove the Ollama app from C drive").
# Not its own uninstaller: that stops every Ollama on the computer and can remove models. The app's own chats and
# settings (%LOCALAPPDATA%\Ollama) stay.
REMOVE_OLLAMA_PS = r"""$ErrorActionPreference = 'SilentlyContinue'
$d = '@DIR@'
$in = { param($p) $p -and $p.Trim('"').StartsWith($d + '\', [StringComparison]::OrdinalIgnoreCase) }
Get-CimInstance Win32_Process | Where-Object { & $in $_.ExecutablePath } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 3
Remove-Item -LiteralPath $d -Recurse -Force -ErrorVariable bad
if (Test-Path -LiteralPath $d) { if ($bad) { $bad[0].CategoryInfo.Reason; $bad[0].CategoryInfo.TargetName | Split-Path -Leaf }; exit 1 }
foreach ($l in @('Ollama.lnk', 'Startup\Ollama.lnk')) { Remove-Item -LiteralPath (Join-Path $env:APPDATA ('Microsoft\Windows\Start Menu\Programs\' + $l)) -Force }
Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Where-Object { & $in $_.GetValue('UninstallString') } | Remove-Item -Recurse -Force
$k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
$old = $k.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')
if ($old) {
  $new = @($old -split ';' | Where-Object { [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ne $d }) -join ';'
  if ($new -ne $old) { $k.SetValue('Path', $new, $k.GetValueKind('Path')) }
}
exit 0
"""


def app_note(text: str) -> None:
    """Why the Ollama app is still there: goes out with the next heartbeat."""
    state["ollama_app_note"] = text
    state["storage"] = {**(state.get("storage") or {}), "ollama_app_note": text}


def remove_ollama_app_loop() -> None:
    """First 4 minutes after the start, then once an hour until it's gone."""
    remove_ollama_app()
    for _ in range(24):
        if remove_ollama_app(3600):
            return


def remove_ollama_app(delay_s: float = 240) -> bool:
    """Once, on the Pocket 4 home, and only when the Forge's own Ollama works. Tested."""
    marker = os.path.join(HERE, "logs", "ollama-app-removed")
    app = os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama")
    if not os.environ.get("LOCALAPPDATA") or machine_id(state["hardware"]) != "pocket" or not is_home_root() or os.path.exists(marker):
        return False
    time.sleep(delay_s)
    try:
        if os.path.isdir(app):
            own = os.path.join(ROOT, "ollama", "bin", "ollama.exe")
            flags = 0x08000000 if IS_WIN else 0
            if not os.path.exists(own) or subprocess.run([own, "--version"], capture_output=True, timeout=60, creationflags=flags).returncode:
                app_note("stays: the Forge's own Ollama doesn't start")
                log("The Ollama app on C: stays: the Forge's own Ollama doesn't start")
                return False
            while time.time() - last_use["ollama"] < 120:  # let a chat finish
                app_note("waiting for the AI to be free for 2 minutes")
                time.sleep(10)
            app_note("being removed")
            size = folder_size(app)
            r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
                                REMOVE_OLLAMA_PS.replace("@DIR@", app.replace("'", "''"))],
                               capture_output=True, timeout=300, creationflags=flags)
            if r.returncode or os.path.isdir(app):
                why = " ".join(((r.stderr or b"") + (r.stdout or b"")).decode("utf-8", "replace").split())[-160:]
                app_note(f"still in use (code {r.returncode}) {why}".strip())
                log("Part of the Ollama app on C: is still in use; trying again at the next start. " + why)
                return False
            log(f"Removed the separate Ollama app from C: ({size / 1e9:.1f} GB freed)")
            if not port_open(OLLAMA_PORT):
                start_engines(state["tier"])  # it was the one running
        os.makedirs(os.path.dirname(marker), exist_ok=True)
        with open(marker, "w", encoding="utf-8") as f:
            f.write(str(int(time.time())))
        state["ollama_app_note"] = ""
        state["storage"] = storage_report()
        return True
    except Exception as e:  # noqa: BLE001
        app_note(f"didn't work: {type(e).__name__}")
        log(f"Removing the Ollama app: {e}; trying again in an hour")
        return False


# ── 5c. home Wi-Fi link (kit 1.9.7) ────────────────────────────────────────────
# The owner, 2026-12-17: "Make the Pocket and Intel connect over home Wi-Fi without internet as primary
# connection." Each drive server says hello on the home network (UDP broadcast, no secrets in it) and opens a
# second door on LAN_PORT that only answers requests signed with its own home key (HMAC, LAN_SKEW_S window).
# The studio never talks to the other machine's address itself (an https page can't call plain http on the
# network): it asks its own drive server, which relays /lan/<id>/... to the other one. Keys are swapped once,
# while online, by the signed-in studio (/og/lan/key + /og/lan/trust); after that a machine that trusts the other
# sends its own key across by itself. Off with "home_link": false.
LAN_PORT = 11501
LAN_BEACON_PORT = 11502
LAN_FILE = os.path.join(HERE, "og-lan.json")
LAN_PEER_TTL_S = 90
LAN_SKEW_S = 120
LAN_BEACON_S = 20
LAN_ID = re.compile(r"[a-z0-9-]{1,32}")
LAN_KEY = re.compile(r"[0-9a-f]{64}")
lan_peers: dict[str, dict] = {}
_lan_lock = threading.Lock()


def lan_load(path: str = LAN_FILE) -> dict:
    """This machine's home key and the keys of the machines it trusts (made on first use)."""
    import secrets
    try:
        with open(path, encoding="utf-8") as f:
            d = json.load(f)
    except Exception:  # noqa: BLE001
        d = {}
    if not isinstance(d, dict):
        d = {}
    changed = False
    if not LAN_KEY.fullmatch(str(d.get("key", ""))):
        d["key"], changed = secrets.token_hex(32), True
    if not isinstance(d.get("trust"), dict):
        d["trust"], changed = {}, True
    if not isinstance(d.get("seen"), dict):
        d["seen"], changed = {}, True
    if changed:
        lan_save(d, path)
    return d


def lan_save(d: dict, path: str = LAN_FILE) -> None:
    tmp = path + ".part"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, indent=2)
    os.replace(tmp, path)


def lan_sign(key: str, ts: int, method: str, path: str, body: bytes | None = b"", nonce: str = "") -> str:
    """Kit 1.9.26: the signature covers the time, a one-time nonce, the method, the path and the body."""
    import hashlib
    import hmac
    digest = hashlib.sha256(body or b"").hexdigest()
    msg = f"v2\n{ts}\n{nonce}\n{method.upper()}\n{path}\n{digest}"
    return hmac.new(bytes.fromhex(key), msg.encode(), hashlib.sha256).hexdigest()


def lan_header(key: str, method: str, path: str, body: bytes | None = b"", now: float | None = None) -> str:
    ts = int(now if now is not None else time.time())
    nonce = os.urandom(12).hex()
    return f"{ts}.{nonce}.{lan_sign(key, ts, method, path, body, nonce)}"


lan_nonces: dict[str, float] = {}
_nonce_lock = threading.Lock()


def lan_check(key: str, header: str | None, method: str, path: str, body: bytes | None = b"",
              now: float | None = None, seen: dict | None = None) -> bool:
    """A request on the home door is signed with this machine's key, recently, for this body, and only once
    (when `seen` is given). Pure + tested."""
    import hmac
    now = now if now is not None else time.time()
    try:
        ts_s, nonce, sig = str(header or "").split(".", 2)
        ts = int(ts_s)
    except ValueError:
        return False
    if not re.fullmatch(r"[0-9a-f]{24}", nonce) or abs(now - ts) > LAN_SKEW_S:
        return False
    if not hmac.compare_digest(sig, lan_sign(key, ts, method, path, body, nonce)):
        return False
    if seen is not None:
        with _nonce_lock:
            for n in [n for n, t in seen.items() if t < now]:
                seen.pop(n, None)
            if nonce in seen or len(seen) > 5000:
                return False
            seen[nonce] = now + 2 * LAN_SKEW_S
    return True


def beacon_body(me: str, trusts: list[str], card: str | None = None, more: dict | None = None) -> bytes:
    """`more`: who's in charge as this machine sees it (og_brain.py: gpu, off, leader)."""
    return json.dumps({"og": "forge", "v": 1, "id": me, "port": LAN_PORT, "kit": VERSION,
                       "trusts": sorted(trusts)[:8], "card": card, **(more or {})}).encode()


def parse_beacon(data: bytes, ip: str, me: str) -> dict | None:
    """Another OG BOT drive server's hello, or None. Pure + tested."""
    try:
        b = json.loads(data[:2048].decode("utf-8"))
    except Exception:  # noqa: BLE001
        return None
    if not isinstance(b, dict) or b.get("og") != "forge":
        return None
    pid, port = str(b.get("id", "")), b.get("port")
    if not LAN_ID.fullmatch(pid) or pid == me or not isinstance(port, int) or not 1 <= port <= 65535:
        return None
    trusts = [t for t in (b.get("trusts") or []) if isinstance(t, str) and LAN_ID.fullmatch(t)][:8]
    card = b.get("card")
    said = {k: b[k] if isinstance(b.get(k), bool) else None for k in ("gpu", "off")}  # None: an older kit
    said["leader"] = b["leader"] if b.get("leader") in ("pocket", "intel") else None
    return {**said, "id": pid, "ip": ip, "port": port, "kit": str(b.get("kit", ""))[:16], "trusts": trusts,
            "card": None if card is None else card if card in ("", *CARD_WHY) else CARD_WHY[2]}


def lan_live(now: float | None = None) -> list[dict]:
    t = now if now is not None else time.time()
    with _lan_lock:
        return [dict(p) for p in lan_peers.values() if t - p.get("at", 0) <= LAN_PEER_TTL_S]


def lan_peer(pid: str) -> dict | None:
    return next((p for p in lan_live() if p["id"] == pid), None)


def lan_me() -> str:
    return machine_id(state.get("hardware") or {})


def private_ip(ip: str) -> bool:
    """A home-network IPv4 address (not loopback, not Tailscale's 100.x). Pure + tested."""
    m = re.fullmatch(r"(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})", ip or "")
    if not m or any(int(x) > 255 for x in m.groups()):
        return False
    a, b = int(m.group(1)), int(m.group(2))
    return a == 10 or (a == 192 and b == 168) or (a == 172 and 16 <= b <= 31)


def local_ips() -> list[str]:
    ips: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    try:  # the address used to reach the network (no packet is sent)
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.168.255.255", 1))
        ips.add(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    return sorted(ip for ip in ips if private_ip(ip))[:6]


def lan_info() -> dict:
    d = lan_load()
    return {"id": lan_me(), "port": LAN_PORT, "trusted": sorted(d["trust"]), "ips": local_ips(),
            "peers": [{"id": p["id"], "ip": p["ip"], "kit": p["kit"], "age_s": int(time.time() - p["at"]),
                       "trusted": p["id"] in d["trust"]} for p in lan_live()]}


def lan_trust(pid: str, key: str, ips: list | None = None) -> bool:
    if not LAN_ID.fullmatch(pid or "") or not LAN_KEY.fullmatch(key or "") or pid == lan_me():
        return False
    good = [ip for ip in (ips or []) if isinstance(ip, str) and private_ip(ip)][:6]
    with _lan_lock:
        d = lan_load()
        changed = False
        if d["trust"].get(pid) != key:
            d["trust"][pid], changed = key, True
            log(f"Home Wi-Fi: now linked with {pid}")
        if good and d["seen"].get(pid) != good:
            d["seen"][pid], changed = good, True  # say hello straight to it too, if broadcasts don't get through
        if changed:
            lan_save(d)
    return True


def hello_targets(seen: dict) -> set[str]:
    """Where hellos go: the broadcast address and every address we know for the other machines. Pure + tested."""
    out = {"255.255.255.255"}
    for v in seen.values():
        for ip in (v if isinstance(v, list) else [v]):
            if isinstance(ip, str) and private_ip(ip):
                out.add(ip)
    return out


def lan_request(peer: dict, key: str, method: str, path: str, body: bytes | None = None, timeout: float = 8,
                ctype: str = "application/json"):
    conn = http.client.HTTPConnection(peer["ip"], peer["port"], timeout=timeout)
    conn.request(method, path, body, {"Content-Type": ctype, "X-OG-LAN": lan_header(key, method, path, body)})
    return conn, conn.getresponse()


def lan_open_firewall() -> None:
    """Allow the home link on private networks (needs admin; otherwise Windows asks once: click Allow)."""
    if not IS_WIN:
        return
    ok = True
    for proto, port in (("TCP", LAN_PORT), ("UDP", LAN_BEACON_PORT)):
        r = subprocess.run(["netsh", "advfirewall", "firewall", "add", "rule", f"name=OG BOT home link {proto}",
                            "dir=in", "action=allow", f"protocol={proto}", f"localport={port}",
                            "profile=private,domain", "remoteip=localsubnet"],
                           capture_output=True, timeout=30, creationflags=0x08000000)
        ok = ok and r.returncode == 0
    if not ok:
        log("Home Wi-Fi: if Windows asks about Python on private networks, click Allow")
        try:
            r = subprocess.run(["powershell", "-NoProfile", "-Command", "[Environment]::GetFolderPath('Desktop')"],
                               capture_output=True, text=True, timeout=30, creationflags=0x08000000)
            desk = r.stdout.strip()
            if os.path.isdir(desk) and lan_firewall_bat(desk):
                log(f"Desktop: double-click '{FIREWALL_BAT}' once and click Yes")
        except Exception as e:  # noqa: BLE001
            log(f"Firewall file skipped: {e}")


# Only an administrator can open the firewall, so this computer gets a one-click file (the owner, 2026-12-22:
# "generate 1 click batch file for me anytime u want me to do something"). Windows asks, the owner clicks Yes.
FIREWALL_BAT = "OG BOT fix home link.bat"
FIREWALL_RULE = "OG BOT home link"
FIREWALL_TEXT = r"""@echo off
title OG BOT home link
rem Lets your other PC reach this one over your home Wi-Fi. Only devices on your home network get in.
net session >nul 2>&1
if not errorlevel 1 goto admin
set "OGME=%~f0"
powershell -NoProfile -Command "Start-Process -FilePath $env:OGME -Verb RunAs"
if errorlevel 1 echo You need to click Yes when Windows asks. Double-click this file to try again.
if errorlevel 1 pause
exit /b
:admin
powershell -NoProfile -Command "$ErrorActionPreference='Stop'; try { @RULES@ } catch { Write-Host $_; exit 1 }"
if errorlevel 1 goto failed
echo.
echo  Done. Your PCs can now reach each other over your home Wi-Fi.
echo  This file removes itself.
echo.
pause
(goto) 2>nul & del "%~f0"
:failed
echo.
echo  That didn't work. Take a photo of this window and send it to Claude.
echo.
pause
"""


def firewall_bat_text() -> str:
    rule = lambda proto, port: (f"New-NetFirewallRule -DisplayName '{FIREWALL_RULE}' -Direction Inbound -Action Allow "  # noqa: E731
                                f"-Protocol {proto} -LocalPort {port} -RemoteAddress LocalSubnet -Profile Any | Out-Null")
    return FIREWALL_TEXT.replace("@RULES@", "; ".join((rule("TCP", LAN_PORT), rule("UDP", LAN_BEACON_PORT))))


def lan_firewall_bat(desk: str, run=subprocess.run) -> bool:
    """Put the one-click file on the desktop until the rule exists. True when it was written now. Tested."""
    path = os.path.join(desk, FIREWALL_BAT)
    r = run(["netsh", "advfirewall", "firewall", "show", "rule", f"name={FIREWALL_RULE}"],
            capture_output=True, timeout=30, creationflags=0x08000000)
    if r.returncode == 0:
        if os.path.exists(path):
            os.remove(path)
        return False
    if os.path.exists(path):
        return False
    with open(path, "w", encoding="ascii", newline="\r\n") as f:
        f.write(firewall_bat_text())
    return True


def lan_beacon_loop(cfg: dict) -> None:
    """Say hello on the home network every LAN_BEACON_S, and hear the other machine's hello."""
    def listen():
        while True:
            try:
                s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                s.bind(("", LAN_BEACON_PORT))
                while True:
                    data, (ip, _) = s.recvfrom(4096)
                    p = parse_beacon(data, ip, lan_me())
                    if not p:
                        continue
                    p["at"] = time.time()
                    with _lan_lock:
                        old = lan_peers.get(p["id"]) or {}
                        new = old.get("ip") != ip
                        lan_peers[p["id"]] = p
                    if any(old.get(k) != p[k] for k in ("gpu", "off", "leader")):
                        brain_step()  # the other PC was docked, undocked or put in game mode: don't wait for the next look
                    if new:
                        log(f"Home Wi-Fi: found {p['id']} at {ip}")
                        try:
                            with _lan_lock:
                                d = lan_load()
                                d["seen"][p["id"]] = ip
                                lan_save(d)
                        except Exception:  # noqa: BLE001
                            pass
                    lan_push_key(p)
            except Exception as e:  # noqa: BLE001
                log(f"Home Wi-Fi listener: {e}")
                time.sleep(30)

    threading.Thread(target=listen, daemon=True).start()
    said = None
    while True:
        try:
            d = lan_load()
            b = brain()
            said, told = state.get("card"), b.hello() if b else None
            body = beacon_body(lan_me(), list(d["trust"]), said, told)
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
            for ip in hello_targets(d["seen"]):
                try:
                    s.sendto(body, (ip, LAN_BEACON_PORT))
                except OSError:
                    pass
            s.close()
        except Exception:  # noqa: BLE001
            pass
        for _ in range(LAN_BEACON_S // 2):
            time.sleep(2)
            if state.get("card") != said or (b and (b.hello() != told or any(
                    p["leader"] and p["leader"] != b.hello()["leader"] for p in lan_live()))):
                break  # a render started or ended, or who's in charge changed: say so at once


_pushed: dict[str, float] = {}


def lan_push_key(peer: dict) -> None:
    """We trust that machine but it doesn't know our key yet: send it across, signed with its key."""
    me = lan_me()
    if me in peer.get("trusts", []) or time.time() - _pushed.get(peer["id"], 0) < 300:
        return
    key = lan_load()["trust"].get(peer["id"])
    if not key:
        return
    _pushed[peer["id"]] = time.time()

    def go():
        try:
            body = json.dumps({"id": me, "key": lan_load()["key"], "ips": local_ips()}).encode()
            conn, r = lan_request(peer, key, "POST", "/og/lan/trust", body)
            r.read()
            conn.close()
        except Exception:  # noqa: BLE001
            pass
    threading.Thread(target=go, daemon=True).start()


def lan_door_loop(cfg: dict) -> None:
    """The second door, for the other machine on the home network (signed requests only)."""
    lan_open_firewall()
    while True:
        try:
            server = QuietServer(("0.0.0.0", LAN_PORT), make_handler(cfg, lan=True))
            server.daemon_threads = True
            server.block_on_close = False
            _running["lan"] = server
            log(f"Home Wi-Fi link on port {LAN_PORT}")
            server.serve_forever()
        except OSError:
            time.sleep(15)


def bind_server(handler, tries: int = 30, wait_s: float = 1.0):
    """The drive server's port, retried while an old copy (just updated) is still stepping aside."""
    for i in range(tries):
        try:
            server = QuietServer(("127.0.0.1", PORT), handler)
            server.daemon_threads = True  # open connections never hold up a restart
            server.block_on_close = False
            return server
        except OSError:
            if i == tries - 1:
                raise
            time.sleep(wait_s)
    return None


def online_loop(cfg: dict) -> None:
    tunnel: subprocess.Popen | None = None
    updated = False
    next_kit_check = time.time() + 60
    next_beat = time.time() + HEARTBEAT_S
    next_probe = 0.0
    dead_since: float | None = None
    while True:
        up = internet(cfg)
        if up != state["online"]:
            log("Internet available" if up else "Offline: everything keeps working locally")
        state["online"] = up
        if up and cfg.get("remote", True) and (tunnel is None or tunnel.poll() is not None):
            state["public_url"], state["registered"] = None, False
            tunnel = run_tunnel(cfg)
            _running["tunnel"] = tunnel
        if up and cfg.get("auto_update_models", True) and not updated and port_open(OLLAMA_PORT):
            updated = True
            threading.Thread(target=update_models, daemon=True).start()
        # Not in the middle of a render or a print (kit 1.9.57): the restart would end it. It's looked at again next time round.
        if up and cfg.get("auto_update_kit", True) and time.time() >= next_kit_check and not kit_must_wait():
            next_kit_check = time.time() + KIT_CHECK_S
            threading.Thread(target=check_kit_update, daemon=True).start()
        # Heartbeat: re-save this machine's live address every 5 minutes, so a stale one (another
        # copy's tunnel, a restart) heals by itself and "last on" in the studio stays true.
        if up and state["public_url"] and time.time() >= next_beat:
            next_beat = time.time() + HEARTBEAT_S
            threading.Thread(target=register, args=(cfg,), daemon=True).start()
        # Self-check, report only: is this machine's address reachable from the internet side? It never
        # replaces the tunnel (kit 1.8.5 did): a new address is "not found" in DNS for minutes, which
        # looks the same as a dead one, so replacing would only make things worse. cloudflared
        # reconnects by itself; the loop above starts a new one only if it exits.
        if up and tunnel and state["public_url"] and time.time() >= next_probe \
                and time.time() - state.get("tunnel_since", 0) > TUNNEL_GRACE_S:
            next_probe = time.time() + 300
            dns = public_dns_status(state["public_url"])
            # This PC's own DNS can cache "not found" for a while: trust public DNS saying the name exists.
            ok = tunnel_ok_from(tunnel_probe(state["public_url"]), dns)
            if ok != state.get("tunnel_ok"):
                log("Internet address works" if ok else f"Internet address not reachable yet: {state['public_url']}")
            state["tunnel_ok"], state["tunnel_dns"] = ok, dns
            dead_since, replace = tunnel_dead_step(dead_since, time.time(), ok, dns)
            if replace:
                log(f"Internet address gone from public DNS for {TUNNEL_DEAD_S // 60} min: starting a new tunnel")
                dead_since = None
                state["tunnel_restarts"] = state.get("tunnel_restarts", 0) + 1
                try:
                    tunnel.terminate()
                except Exception:  # noqa: BLE001
                    pass
                # The loop above starts a new tunnel once this one has exited.
        time.sleep(30)


def beast_over_wifi() -> dict | None:
    """The docked Pocket on the home Wi-Fi with a free card, or None. Lets the Intel hand it the 14B work."""
    for peer in lan_live():
        key = lan_load()["trust"].get(peer["id"])
        if not key:
            continue
        try:
            got = []
            for path in ("/og/status", "/comfy/queue"):
                conn, r = lan_request(peer, key, "GET", path)
                got.append((r.status, json.loads(r.read() or b"{}")))
                conn.close()
            (s1, st), (s2, q) = got
            if s1 == 200 and st.get("beast") and not st.get("forge_off") and not (
                    s2 == 200 and (q.get("queue_running") or q.get("queue_pending"))):
                return peer
        except Exception:  # noqa: BLE001
            continue
    return None


def chat_over_wifi(body: bytes) -> bytes:
    peer = beast_over_wifi()
    if not peer:
        raise OSError("the docked Pocket is busy or away")
    conn, r = lan_request(peer, lan_load()["trust"][peer["id"]], "POST", "/ollama/api/chat", body, timeout=1800)
    try:
        data = r.read()
        if r.status != 200:
            raise OSError(f"the Pocket answered {r.status}")
        return data
    finally:
        conn.close()


def repair_ready() -> bool:
    """OG BOT's self-repair needs 14B models: the Intel borrows the docked Pocket's card and waits when it's away;
    nobody starts one while a render has the card."""
    if forge_is_off() or not SelfRepair:
        return False
    import og_self_repair as osr
    smooth = bool(state["hardware"].get("smooth"))
    osr.CHAT_VIA = chat_over_wifi if smooth else None
    # Docked, Ollama already runs with 32k context: asking for another size makes it load the model again.
    osr.CTX = None if smooth or state["tier"] == "ultra" else 16384
    if smooth:
        return beast_over_wifi() is not None
    return port_open(OLLAMA_PORT) and not (state["tier"] == "ultra" and comfy_working())


def repair_loop() -> None:
    while True:
        time.sleep(60)
        if repair and not forge_is_off():
            try:
                repair.pull_tasks()  # kit 1.9.34: the owner's `ogbot-task` issues on GitHub
            except Exception as e:  # noqa: BLE001
                log(f"Self-repair tasks: {e}")
        if repair and repair.waiting() and repair_ready():
            try:
                repair.tick()
            except Exception as e:  # noqa: BLE001
                log(f"Self-repair error: {e}")


def dock_loop(cfg: dict) -> None:
    """The RTX 5080 comes and goes with the Pocket 4's dock: re-check every minute so the studio
    shows the GPU live, and start ComfyUI as soon as it's docked."""
    while True:
        _dock_now.wait(60)
        _dock_now.clear()
        if forge_is_off():
            time.sleep(5)
            continue  # game mode: no hardware checks or restarts while you play
        try:
            hw = scan_hardware(quiet=True)
        except Exception as e:  # noqa: BLE001
            log(f"Hardware re-check failed: {e}")
            continue
        changed = hw["tier"] != state["tier"]
        state["hardware"] = hw
        if changed:
            state["tier"] = hw["tier"]
            log("RTX 5080 docked: beast mode" if hw["tier"] == "ultra" else "RTX 5080 undocked: portable mode")
            set_power(state["tier"])
            restart_ollama(state["tier"])
            start_engines(state["tier"])
            threading.Thread(target=warm_up, daemon=True).start()
            if state["public_url"]:
                register(cfg)



# ── 6. Pocket 4 home (kit 1.9.1): everything off the drive, by itself ─────────────
# On the Pocket 4, running from the drive, the server moves OG BOT to <home drive>:\OFFLINE FORGE\OG BOT
# in the background: fresh engines (newest ComfyUI portable and Ollama, downloaded), and from the drive
# ONLY the models OG BOT uses that fit this hardware (the roster, <=14B, and the image workflows' files).
# Required ones the drive lacks download on the new home's first start. The drive keeps running until
# everything is in place; then home.txt is written and a helper swaps the drive's processes for the home's.
# Opt out with "move_home": false in og-drive.json. Setup option P runs the same thing in a window.
HOME_SUB = ("OFFLINE FORGE", "OG BOT")
COMFY_7Z_URL = pinned_url("comfyui")  # pinned (kit 1.9.30): see PINNED
OLLAMA_ZIP_URL = pinned_url("ollama")
HOME_KEEP_FREE = 20 * 1024**3
# (ComfyUI models subfolder, file): what the Forge's image workflows load (get-comfy-models.bat).
IMAGE_FILES = [
    ("diffusion_models", "z_image_turbo_bf16.safetensors"),
    ("text_encoders", "qwen_3_4b.safetensors"),
    ("vae", "ae.safetensors"),
    ("checkpoints", "sd_xl_base_1.0.safetensors"),
    ("text_encoders", "clip_l.safetensors"),
    ("text_encoders", "t5xxl_fp8_e4m3fn.safetensors"),
    ("diffusion_models", "flux1-schnell.safetensors"),
    ("unet", "flux1-schnell.safetensors"),
    ("checkpoints", "flux1-schnell-fp8.safetensors"),
]
REQUIRED_IMAGES = IMAGE_FILES[:3]  # Z-Image Turbo


def home_dir(cfg: dict) -> str:
    letter = (str(cfg.get("home_drive") or "E").strip()[:1] or "E").upper()
    return os.path.join(letter + ":" + os.sep, *HOME_SUB)


def home_file() -> str:
    return os.path.join(os.environ.get("LOCALAPPDATA", ""), "OG-BOT", "home.txt")


def handover_due(here: str, home_txt: str | None, exists=os.path.exists) -> str | None:
    """Kit 1.9.5: the home folder to hand over to, when this server still runs from the drive although the move
    finished (home.txt written, the home's launcher in place). Kit 1.9.1-1.9.4 built a switch-over command
    PowerShell couldn't read, so the Pocket kept running from the drive. Pure + tested."""
    home = (home_txt or "").strip()
    if not home:
        return None
    if os.path.normcase(os.path.abspath(here)).startswith(os.path.normcase(os.path.abspath(home))):
        return None  # this is the home
    return home if exists(os.path.join(home, "OG-BOT", "launch-hub.bat")) else None


def stop_command(root: str, keep_pid: int) -> str:
    """PowerShell that stops everything running from that folder and the old watcher, but not the helper that runs it,
    nor an Explorer window that shows the folder. Built from one template so the braces always match. Pure + tested."""
    template = ("$r='@ROOT@'; Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.ProcessId -ne @KEEP@ -and "
                "(($_.ExecutablePath -and $_.ExecutablePath.StartsWith($r, [StringComparison]::OrdinalIgnoreCase)) -or "
                "($_.CommandLine -and $_.Name -match '^(python|pythonw|powershell|cmd|ollama|cloudflared|node|git)' -and "
                "($_.CommandLine.IndexOf($r, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or "
                "$_.CommandLine.Contains('drive-watcher.ps1')))) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force "
                "-ErrorAction SilentlyContinue }")
    return template.replace("@ROOT@", root.replace("'", "''")).replace("@KEEP@", str(int(keep_pid)))


def move_home_due(cfg: dict, machine: str, root: str = ROOT) -> str | None:
    """The home folder to move to, or None (not the Pocket, already there, opted out, done before)."""
    if not IS_WIN or cfg.get("move_home") is False or machine != "pocket":
        return None
    home = home_dir(cfg)
    if os.path.splitdrive(root)[0].upper() == os.path.splitdrive(home)[0].upper():
        return None  # already running from the home drive
    if not os.path.isdir(os.path.splitdrive(home)[0] + os.sep) or os.path.exists(home_file()):
        return None
    if os.path.exists(os.path.join(HERE, "logs", "home-moved")):
        return None
    return home


def model_manifest(models: str, name: str) -> str:
    base, _, tag = name.partition(":")
    parts = base.split("/")
    if len(parts) == 1:
        parts = ["library"] + parts
    return os.path.join(models, "manifests", "registry.ollama.ai", *parts, tag or "latest")


def manifest_blobs(path: str) -> list[str]:
    with open(path, encoding="utf-8") as f:
        m = json.load(f)
    digests = [m.get("config", {}).get("digest")] + [x.get("digest") for x in m.get("layers", [])]
    return [d.replace(":", "-") for d in digests if d]


def plan_model_copy(src: str, dst: str, copy_ollama: bool = True) -> tuple[list[tuple[str, str]], list[str], list[str]]:
    """(files to copy, roster models found complete on the drive, image files found). Only what OG BOT
    uses and what fits: the roster (both tiers, <=14B) and IMAGE_FILES. Each manifest comes after its
    blobs, so a model only shows up once all of it is there. copy_ollama=False (kit 1.9.4 default): the
    AI models are listed in `found` but not copied; the new home downloads them fresh instead."""
    pairs: list[tuple[str, str]] = []
    found: list[str] = []
    s_m, d_m = os.path.join(src, "ollama", "models"), os.path.join(dst, "ollama", "models")
    for name in dict.fromkeys(ROSTER["ultra"] + ROSTER["handheld"]):
        if model_too_big(name):
            continue
        mf = model_manifest(s_m, name)
        try:
            blobs = [os.path.join(s_m, "blobs", b) for b in manifest_blobs(mf)]
        except (OSError, ValueError):
            continue
        if not all(os.path.isfile(b) for b in blobs):
            continue  # half a model: it downloads fresh instead
        if copy_ollama:
            pairs += [(b, os.path.join(d_m, "blobs", os.path.basename(b))) for b in blobs]
            pairs.append((mf, model_manifest(d_m, name)))
        found.append(name)
    images: list[str] = []
    s_c = os.path.join(src, "ComfyUI_windows_portable", "ComfyUI", "models")
    d_c = os.path.join(dst, "ComfyUI_windows_portable", "ComfyUI", "models")
    for sub, fname in IMAGE_FILES:
        p = os.path.join(s_c, sub, fname)
        if os.path.isfile(p):
            pairs.append((p, os.path.join(d_c, sub, fname)))
            images.append(f"{sub}/{fname}")
    seen: set[str] = set()
    pairs = [(a, b) for a, b in pairs if not (b.lower() in seen or seen.add(b.lower()))]
    return pairs, found, images


class SlowCopy(Exception):
    """The drive reads this file too slowly (damaged spots or a slow link): get it another way."""


SLOW_COPY_AFTER_S = 180     # judge a file's speed after 3 minutes
SLOW_COPY_MB_S = 2.0        # the Pocket read one model at 0.4 MB/s for hours (kit 1.9.4)


def copy_whole(src: str, dst: str, progress=None, every_s: float = 15.0,
               slow_after_s: float | None = None, slow_mb_s: float = SLOW_COPY_MB_S) -> None:
    """Copy to <dst>.part and rename when complete; skip a file already there with the same size.
    progress(copied_bytes, total_bytes, bytes_per_s) is called every `every_s` seconds (kit 1.9.3: a 5-hour
    copy showed no sign of life, so the studio couldn't tell slow from stuck)."""
    if os.path.exists(dst) and os.path.getsize(dst) == os.path.getsize(src):
        return
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    total = os.path.getsize(src)
    copied, t0 = 0, time.time()
    last = t0
    with open(src, "rb") as a, open(dst + ".part", "wb") as b:
        while True:
            chunk = a.read(16 * 1024 * 1024)
            if not chunk:
                break
            b.write(chunk)
            copied += len(chunk)
            now = time.time()
            if progress and now - last >= every_s:
                last = now
                progress(copied, total, copied / max(now - t0, 0.001))
            if slow_after_s is not None and now - t0 >= slow_after_s \
                    and copied / (now - t0) < slow_mb_s * 1024**2 and copied < total:
                break
    if copied < total:
        try:
            os.remove(dst + ".part")
        except OSError:
            pass
        raise SlowCopy(f"{os.path.basename(src)}: {copied / max(time.time() - t0, 0.001) / 1024**2:.1f} MB/s")
    os.replace(dst + ".part", dst)


def download_to(url: str, dst: str, pin: str | None = None) -> None:
    """Download with resume (Range) into <dst>.part, check it against the pinned checksum, then rename."""
    part = dst + ".part"
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    have = os.path.getsize(part) if os.path.exists(part) else 0
    req = urllib.request.Request(url, headers={"User-Agent": "og-drive", **({"Range": f"bytes={have}-"} if have else {})})
    with urllib.request.urlopen(req, timeout=60) as r, open(part, "ab" if have and r.status == 206 else "wb") as f:
        shutil.copyfileobj(r, f, 8 * 1024 * 1024)
    if pin:
        check_download(part, pin)
    os.replace(part, dst)


def extract_7z(archive: str, dest: str) -> bool:
    """Windows 11's tar reads .7z; else 7-Zip (installed with winget if missing)."""
    tries = [["tar", "-xf", archive, "-C", dest]]
    sz = os.path.join(os.environ.get("ProgramFiles", ""), "7-Zip", "7z.exe")
    tries.append([sz, "x", archive, f"-o{dest}", "-y"])
    probe = os.path.join(dest, "ComfyUI_windows_portable", "python_embeded", "python.exe")
    for i, cmd in enumerate(tries):
        if i == 1 and not os.path.exists(sz):
            subprocess.run(["winget", "install", "-e", "--id", "7zip.7zip", "--silent", "--accept-package-agreements",
                            "--accept-source-agreements"], capture_output=True, timeout=900, creationflags=0x08000000)
        try:
            subprocess.run(cmd, capture_output=True, timeout=3600, creationflags=0x08000000 if IS_WIN else 0)
        except (OSError, subprocess.SubprocessError):
            continue
        if os.path.exists(probe):
            return True
    return False


def move_stage(stage: str, **extra) -> None:
    state["move_home"] = {"stage": stage, "at": int(time.time()), **extra}
    log(f"Pocket 4 home: {stage}")


def pull_list(fresh: list[str], found: list[str], on_home) -> list[str]:
    """Models the new home downloads on its first start: the required CORE ones first (the ones the drive
    lacked, or all of them when models aren't copied), then the drive's other roster models. Pure + tested."""
    want = [m for m in CORE if m in fresh or m not in found] + [m for m in fresh if m not in CORE]
    return [m for m in dict.fromkeys(want) if not on_home(m)]


def models_size(models_dir: str, names: list[str]) -> int:
    total = 0
    for name in names:
        try:
            for b in manifest_blobs(model_manifest(models_dir, name)):
                total += os.path.getsize(os.path.join(models_dir, "blobs", b))
        except (OSError, ValueError):
            pass
    return total


def remove_parts(folder: str) -> None:
    try:
        for f in os.listdir(folder):
            if f.endswith(".part"):
                os.remove(os.path.join(folder, f))
    except OSError:
        pass


def move_home(cfg: dict, home: str, say=None) -> bool:
    """Fresh engines + only the models that are used and fit, then switch over. True when switched."""
    say = say or (lambda m: None)
    try:
        # Kit 1.9.4 (the owner, 2026-12-17): the AI models download fresh on the new home instead of being
        # copied off the drive (it read one at 0.4 MB/s for hours). "copy_models": true brings back copying.
        copy_ollama = bool(cfg.get("copy_models", False))
        pairs, found, images = plan_model_copy(ROOT, home, copy_ollama)
        todo = [(s, d) for s, d in pairs if not (os.path.exists(d) and os.path.getsize(d) == os.path.getsize(s))]
        need = sum(os.path.getsize(s) for s, _ in todo) + 8 * 1024**3  # + the fresh engines
        if not copy_ollama:
            need += models_size(os.path.join(ROOT, "ollama", "models"), found)  # downloaded later
            remove_parts(os.path.join(home, "ollama", "models", "blobs"))  # half-copied leftovers
        os.makedirs(home, exist_ok=True)
        free = shutil.disk_usage(home).free
        say(f"AI models to bring: {', '.join(found) or 'none'}; image models: {len(images)}; "
            f"about {need / 1024**3:.0f} GB, {free / 1024**3:.0f} GB free")
        if need > free - HOME_KEEP_FREE:
            move_stage("waiting", error=f"needs {need / 1024**3:.0f} GB + 20 GB spare on {home[:2]}")
            return False
        dl = os.path.join(home, "_downloads")
        comfy_py = os.path.join(home, "ComfyUI_windows_portable", "python_embeded", "python.exe")
        if not os.path.exists(comfy_py):
            move_stage("downloading ComfyUI (newest)")
            say("Downloading the newest ComfyUI (about 2 GB) ...")
            download_to(COMFY_7Z_URL, os.path.join(dl, "comfy.7z"), "comfyui")
            move_stage("unpacking ComfyUI")
            if not extract_7z(os.path.join(dl, "comfy.7z"), home):
                move_stage("failed", error="couldn't unpack ComfyUI")
                return False
        move_stage("installing ComfyUI custom nodes (newest)")
        install_custom_nodes(ROOT, home)
        os.makedirs(os.path.join(home, "OG-BOT", "logs"), exist_ok=True)
        with open(os.path.join(home, "OG-BOT", "logs", "nodes-done"), "w", encoding="utf-8") as f:
            f.write(str(int(time.time())))
        oll = os.path.join(home, "ollama", "bin", "ollama.exe")
        if not os.path.exists(oll):
            move_stage("downloading Ollama (newest)")
            say("Downloading the newest Ollama ...")
            download_to(OLLAMA_ZIP_URL, os.path.join(dl, "ollama.zip"), "ollama")
            import zipfile
            with zipfile.ZipFile(os.path.join(dl, "ollama.zip")) as z:
                z.extractall(os.path.join(home, "ollama", "bin"))
        skipped: list[str] = []
        for i, (s, d) in enumerate(todo, 1):
            move_stage("copying models", done=i - 1, of=len(todo), file=os.path.basename(d))
            say(f"[{i}/{len(todo)}] {os.path.basename(d)} ({os.path.getsize(s) / 1024**3:.1f} GB)")
            started = int(time.time())

            def report(c: int, t: int, bps: float, i=i, d=d, started=started) -> None:
                state["move_home"] = {"stage": "copying models", "at": int(time.time()), "done": i - 1,
                                      "of": len(todo), "file": os.path.basename(d), "file_started": started,
                                      "mb": c // 1024**2, "file_mb": t // 1024**2, "mb_s": round(bps / 1024**2, 1)}
            try:
                copy_whole(s, d, report, slow_after_s=SLOW_COPY_AFTER_S)
            except SlowCopy as e:
                # Too slow to read off the drive: Z-Image downloads fresh on the home's first start
                # (get-comfy-models.bat); other image files stay on the drive.
                skipped.append(os.path.basename(d))
                log(f"Pocket 4 home: skipped a slow file ({e})")
        move_stage("installing the kit")
        kit = os.path.join(home, "OG-BOT")
        os.makedirs(os.path.join(kit, "logs"), exist_ok=True)
        for name in KIT_FILES + ["og-drive.json"]:
            if os.path.exists(os.path.join(HERE, name)):
                shutil.copyfile(os.path.join(HERE, name), os.path.join(kit, name))
        missing = pull_list(found if not copy_ollama else [], found,
                            lambda m: os.path.isfile(model_manifest(os.path.join(home, "ollama", "models"), m)))
        with open(os.path.join(kit, "logs", "pull-these.txt"), "w", encoding="utf-8") as f:
            f.write("".join(m + "\n" for m in missing))
        os.makedirs(os.path.join(home, "ollama", "models"), exist_ok=True)
        shutil.rmtree(dl, ignore_errors=True)
        move_stage("switching over")
        switch_to_home(home)
        return True
    except Exception as e:  # noqa: BLE001
        move_stage("failed", error=str(e)[:300])
        return False


def switch_to_home(home: str) -> None:
    """home.txt + watcher + desktop icons, then a detached helper stops everything running from the
    drive (this server too) and starts the watcher, which starts the home."""
    app = os.path.join(os.environ.get("LOCALAPPDATA", ""), "OG-BOT")
    os.makedirs(app, exist_ok=True)
    with open(home_file(), "w", encoding="utf-8") as f:
        f.write(home + "\n")
    shutil.copyfile(os.path.join(HERE, "drive-watcher.ps1"), os.path.join(app, "drive-watcher.ps1"))
    os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
    with open(os.path.join(HERE, "logs", "home-moved"), "w", encoding="utf-8") as f:
        f.write(home + "\n")
    startup = os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs", "Startup")
    vbs = os.path.join(startup, "og-bot-drive-watcher.vbs")
    try:
        os.remove(os.path.join(startup, "og-bot-ai-mode.vbs"))
    except OSError:
        pass
    launcher = os.path.join(home, "OG-BOT", "launch-hub.bat")
    with open(vbs, "w", encoding="utf-8") as f:
        f.write('CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy '
                f'Bypass -File ""{os.path.join(app, "drive-watcher.ps1")}""", 0, False\r\n')
    desk = os.path.join(os.environ.get("USERPROFILE", ""), "Desktop")
    if os.path.isdir(desk):
        with open(os.path.join(desk, "OG BOT AI MODE.bat"), "w", encoding="utf-8") as f:
            f.write(f'@start "OG-BOT" /min "{launcher}" auto\r\n')
    if not IS_WIN:
        return
    run_switch(home)


def startup_vbs() -> str:
    startup = os.path.join(os.environ.get("APPDATA", ""), "Microsoft", "Windows", "Start Menu", "Programs", "Startup")
    return os.path.join(startup, "og-bot-drive-watcher.vbs")


def run_switch(new: str) -> None:
    """Hand over to the new home: a second copy of this program (`--switch-to`, started like a kit update restarts)
    does it. Until kit 1.9.12 a detached PowerShell was meant to, which Windows never ran: only the next restart of the
    Pocket moved it over."""
    log(f"New home ready: switching to {new} now")
    subprocess.Popen(["cmd", "/c", "start", "OG-BOT switch", "/min", sys.executable,
                      os.path.join(HERE, "og-drive-server.py"), "--switch-to", new], cwd=HERE)

    def still_here() -> None:
        time.sleep(420)  # the helper stops this program long before that
        move_stage("failed", to=new[:1], error="the switch-over didn't happen; it's done at the next restart of this computer")
    threading.Thread(target=still_here, daemon=True).start()


def switch_failed_file() -> str:
    return os.path.join(HERE, "logs", f"switch-failed-{VERSION}")


def server_answers() -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORT}/og/status", timeout=5) as r:
            return r.status == 200
    except Exception:  # noqa: BLE001
        return False


def start_server_at(root: str) -> None:
    py = os.path.join(root, "ComfyUI_windows_portable", "python_embeded", "python.exe")
    kit = os.path.join(root, "OG-BOT")
    subprocess.Popen(["cmd", "/c", "start", "OG-BOT drive server", "/min", py if os.path.exists(py) else sys.executable,
                      os.path.join(kit, "og-drive-server.py")], cwd=kit)


def stop_old_home() -> bool:
    """Stop everything of the old home except this helper. True when its drive server is gone."""
    for _ in range(3):
        subprocess.run(["powershell", "-NoProfile", "-Command", stop_command(ROOT, os.getpid())],
                       capture_output=True, timeout=120, creationflags=0x08000000 if IS_WIN else 0)
        for _ in range(10):
            if not port_open(PORT):
                return True
            time.sleep(1)
    return False


def switch_helper(new: str, wait_s: int = 240) -> bool:
    """`--switch-to <home>`: stop the old home, start the new one, go back to the old one if it doesn't answer. Tested."""
    ok = False
    time.sleep(3)  # let the one that started this finish what it was saying
    if stop_old_home():
        start_server_at(new)
        end = time.time() + wait_s
        while not ok and time.time() < end:
            time.sleep(3)
            ok = server_answers()
    if not ok and is_home_root():
        log(f"{new} didn't start: staying on {ROOT}")
        with open(home_file(), "w", encoding="utf-8") as f:
            f.write(ROOT + "\n")
        os.makedirs(os.path.join(HERE, "logs"), exist_ok=True)
        with open(switch_failed_file(), "w", encoding="utf-8") as f:
            f.write(new + "\n")
        if not port_open(PORT):
            start_server_at(ROOT)
    if os.path.exists(startup_vbs()):  # the watcher, reading home.txt afresh
        subprocess.Popen(["wscript.exe", startup_vbs()], creationflags=0x08000000 if IS_WIN else 0)
    return ok


def home_loop(cfg: dict) -> None:
    """Once per start: wait for the hardware scan to settle, then move if this is the Pocket on the drive."""
    time.sleep(120)
    if IS_WIN:
        try:
            with open(home_file(), encoding="utf-8") as f:
                ready = handover_due(HERE, f.readline())
        except OSError:
            ready = None
        if ready and os.path.exists(startup_vbs()):
            log(f"Pocket 4 home: the move to {ready} finished earlier; handing over now")
            if is_home_root():
                while move_blocked():
                    time.sleep(30)
                try:
                    copy_home(ready)  # what changed since the copy, this kit included
                except Exception as e:  # noqa: BLE001
                    move_stage("failed", to=ready[:1], error=str(e)[:300])
                    return
                move_stage("switching over", to=ready[:1])
            run_switch(ready)
            return
    home = move_home_due(cfg, machine_id(state["hardware"]))
    if home:
        log(f"Pocket 4 home: moving OG BOT to {home} in the background (the drive keeps working until it's ready)")
        move_home(cfg, home)
        return
    if IS_WIN and machine_id(state["hardware"]) == "pocket" and is_home_root():
        finish_relocation()
        relocate(cfg)


# ── the home changes drive (kit 1.9.12; the owner, 2026-12-22: "where ever it is, move it to d drive, create new
# folder and organise properly inside sub folders") ──
# Everything is copied while the Forge keeps running, the copy is tried out, then it switches over like the first move.
# The old folder is only removed by the new home, after it runs and every file has been compared.
RELOCATE_TO = "D"  # og-drive.json "home_drive" overrides
MOVED_FROM = "moved-from.txt"
WHAT_IS_WHERE = """OFFLINE FORGE: everything for the local AI lives in here.

OG BOT\\ollama\\models                                  chat and coding AI models
OG BOT\\ollama\\bin                                     the program that runs them
OG BOT\\ComfyUI_windows_portable\\ComfyUI\\models       image and 3D AI models
OG BOT\\ComfyUI_windows_portable\\ComfyUI\\output       pictures it made
OG BOT\\prints                                         3D printer files
OG BOT\\projects                                       websites and apps you saved
OG BOT\\OG-BOT                                         the Forge's own program and settings

Please don't rename or move these folders: the Forge looks for them here.
"""


def move_skipped(rel: str) -> bool:
    """Files that stay behind: logs and notes about this copy, caches. `rel` uses forward slashes. Pure + tested."""
    parts = rel.split("/")
    if "__pycache__" in parts or parts[0] == "_downloads":
        return True
    if parts[0] != "OG-BOT":
        return False
    return ("node_modules" in parts or parts[1:] in (["tunnel.json"], ["logs", "home-moved"], ["logs", "ollama-started.json"], ["logs", MOVED_FROM])
            or (parts[1:2] == ["logs"] and (parts[-1].endswith(".log") or parts[-1].startswith("tidy-"))))


def move_files(root: str) -> list[str]:
    out = []
    for d, _, files in os.walk(root):
        for n in files:
            rel = os.path.relpath(os.path.join(d, n), root).replace(os.sep, "/")
            if not move_skipped(rel):
                out.append(rel)
    return sorted(out)


def needs_copy(src: str, dst: str) -> bool:
    """Missing, or older/different. A newer file at the new home is left alone. Tested."""
    try:
        d = os.stat(dst)
    except OSError:
        return True
    s = os.stat(src)
    if d.st_mtime > s.st_mtime + 2:
        return False
    return s.st_size != d.st_size or s.st_mtime > d.st_mtime + 2


def file_sha(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 22), b""):
            h.update(b)
    return h.hexdigest()


def copy_kept(src: str, dst: str, progress=None) -> None:
    if os.path.exists(dst):
        os.chmod(dst, 0o666)  # Windows won't replace a read-only file (git's are)
        os.remove(dst)
    copy_whole(src, dst, progress)
    shutil.copystat(src, dst)


def remove_tree(path: str) -> None:
    """rmtree that also removes read-only files; anything still in use is left."""
    def again(func, p, _):
        try:
            os.chmod(p, 0o777)
            func(p)
        except OSError:
            pass
    shutil.rmtree(path, onerror=again)


def drive_refusal(kind: int, bus: str, free: int, need: int, old_drive: bool) -> str | None:
    """Why the Forge can't live on that drive, or None. Pure + tested."""
    if kind != 3:
        return "that drive isn't there, or isn't a built-in one"
    if old_drive or bus.upper() in ("USB", "SD", "MMC"):
        return "that's a plug-in drive: the Forge would stop when it's unplugged"
    if not bus:
        return "couldn't check what kind of drive it is"
    if free < need + HOME_KEEP_FREE:
        return f"needs {(need + HOME_KEEP_FREE) / 1e9:.0f} GB free, it has {free / 1e9:.0f} GB"
    return None


def drive_facts(letter: str) -> tuple[int, str, int, bool]:
    root = letter + ":" + os.sep
    kind = ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(root))
    if kind != 3:
        return kind, "", 0, False
    r = subprocess.run(["powershell", "-NoProfile", "-Command", f"(Get-Partition -DriveLetter {letter} | Get-Disk).BusType"],
                       capture_output=True, text=True, timeout=60, creationflags=0x08000000)
    return kind, (r.stdout or "").strip(), shutil.disk_usage(root).free, os.path.isdir(os.path.join(root, "OFFLINE AI"))


def move_blocked() -> bool:
    """Not while gaming, rendering, printing or downloading models."""
    desk = _print["desk"]
    return forge_is_off() or comfy_working() or bool(desk and desk.busy()) or (
        os.path.exists(os.path.join(HERE, "logs", "pull-these.txt")))


def copy_home(new: str, wait=lambda: None) -> int:
    """Copy what's missing or changed. Returns how many files that was. Tested."""
    todo = [r for r in move_files(ROOT) if needs_copy(os.path.join(ROOT, *r.split("/")), os.path.join(new, *r.split("/")))]
    said = 0.0
    for i, rel in enumerate(todo):
        wait()
        src, dst = os.path.join(ROOT, *rel.split("/")), os.path.join(new, *rel.split("/"))
        size = os.path.getsize(src) if os.path.exists(src) else 0

        def tell(done: int, total: int, bps: float, i=i) -> None:
            state["move_home"] = {"stage": "copying models", "to": new[:1], "at": int(time.time()), "done": i, "of": len(todo),
                                  "mb": done // 1024**2, "file_mb": total // 1024**2, "mb_s": round(bps / 1024**2)}
        if time.time() - said > 15:
            said = time.time()
            tell(0, size, 0)
        try:
            copy_kept(src, dst, tell)
        except FileNotFoundError:
            continue  # a temporary file that's gone again
        except PermissionError:
            if size > 50e6:
                raise
            log(f"In use, comes over after the switch: {os.path.basename(src)}")  # finish_relocation copies it
    return len(todo)


def new_home_works(new: str) -> str | None:
    """Try the copy's Python, server file and Ollama before relying on them. None = fine."""
    py = os.path.join(new, "ComfyUI_windows_portable", "python_embeded", "python.exe")
    me = os.path.join(new, "OG-BOT", "og-drive-server.py")
    checks = [[py, "-c", "import ssl, json, ctypes, sys; compile(open(sys.argv[1], encoding='utf-8').read(), 'kit', 'exec')", me]]
    exe = os.path.join(new, "ollama", "bin", "ollama.exe")
    if os.path.exists(os.path.join(ROOT, "ollama", "bin", "ollama.exe")):
        checks.append([exe, "--version"])
    for c in checks:
        try:
            r = subprocess.run(c, capture_output=True, text=True, timeout=120, creationflags=0x08000000 if IS_WIN else 0)
        except (OSError, subprocess.SubprocessError) as e:
            return f"{os.path.basename(c[0])} doesn't start there ({e})"
        if r.returncode:
            return f"{os.path.basename(c[0])} doesn't start there"
    return None if os.path.exists(os.path.join(new, "OG-BOT", "launch-hub.bat")) else "the starter file is missing"


def relocate(cfg: dict) -> bool:
    letter = (str(cfg.get("home_drive") or RELOCATE_TO).strip()[:1] or RELOCATE_TO).upper()
    if cfg.get("move_home") is False or os.path.splitdrive(ROOT)[0][:1].upper() == letter:
        return False
    new = os.path.join(letter + ":" + os.sep, *HOME_SUB)
    if os.path.exists(switch_failed_file()):  # don't stop and start the Forge over and over
        move_stage("failed", to=letter, error="the copy there didn't start, so the Forge stays where it was")
        return False
    try:
        kind, bus, free, old_drive = drive_facts(letter)
        need = sum(os.path.getsize(p) for r in move_files(ROOT)
                   for p in [os.path.join(ROOT, *r.split("/"))] if needs_copy(p, os.path.join(new, *r.split("/"))))
        no = drive_refusal(kind, bus, free, need, old_drive)
        if no:
            move_stage("waiting", to=letter, error=no)
            return False

        def wait() -> None:
            while move_blocked():
                time.sleep(30)
        wait()
        move_stage("getting ready", to=letter)
        copy_home(new, wait)
        wait()
        deadline = time.time() + 900  # let a chat finish
        while time.time() - last_use["ollama"] < 120 and time.time() < deadline:
            time.sleep(10)
        move_stage("checking the copy", to=letter)
        copy_home(new)  # what changed meanwhile
        bad = new_home_works(new)
        if bad:
            move_stage("failed", to=letter, error=bad)
            return False
        kit = os.path.join(new, "OG-BOT")
        c = {}
        if os.path.exists(os.path.join(kit, "og-drive.json")):
            with open(os.path.join(kit, "og-drive.json"), encoding="utf-8") as f:
                c = json.load(f)
        with open(os.path.join(kit, "og-drive.json"), "w", encoding="utf-8") as f:
            json.dump({**c, "home_drive": letter}, f, indent=2)
        os.makedirs(os.path.join(kit, "logs"), exist_ok=True)
        with open(os.path.join(kit, "logs", MOVED_FROM), "w", encoding="utf-8") as f:
            f.write(ROOT + "\n")
        with open(os.path.join(os.path.dirname(new), "WHAT IS WHERE.txt"), "w", encoding="utf-8", newline="\r\n") as f:
            f.write(WHAT_IS_WHERE)
        move_stage("switching over", to=letter)
        switch_to_home(new)
        return True
    except Exception as e:  # noqa: BLE001
        move_stage("failed", to=letter, error=str(e)[:300])
        return False


def finish_relocation(settle_s: float = 600) -> bool:
    """On the new home: bring over anything still missing, compare every file, then remove the old folder. Tested."""
    note = os.path.join(HERE, "logs", MOVED_FROM)
    try:
        with open(note, encoding="utf-8") as f:
            old = f.readline().strip()
    except OSError:
        return False
    same = os.path.normcase(os.path.realpath(old)) == os.path.normcase(os.path.realpath(ROOT))
    if not old or same or not is_home_root(old) or not os.path.isdir(old):
        os.remove(note)
        return False
    time.sleep(settle_s)
    try:
        if not forge_is_off() and not port_open(OLLAMA_PORT):
            raise OSError("the AI engine isn't running on the new home yet")
        move_stage("checking every file", to=ROOT[:1])
        for rel in move_files(old):
            src, dst = os.path.join(old, *rel.split("/")), os.path.join(ROOT, *rel.split("/"))
            if needs_copy(src, dst):
                copy_kept(src, dst)
            if os.stat(dst).st_mtime > os.stat(src).st_mtime + 2:
                continue  # used and changed here since
            if file_sha(src) != file_sha(dst):
                copy_kept(src, dst)
                if file_sha(src) != file_sha(dst):
                    raise OSError(f"{os.path.basename(dst)} didn't copy correctly")
        size = folder_size(old)
        remove_tree(old)
        if os.path.isdir(old):
            log("Some old files are still in use; removing them at the next start")
        else:
            os.remove(note)
            try:
                os.rmdir(os.path.dirname(old))  # only when nothing else is in it
            except OSError:
                pass
        log(f"Moved to {ROOT}: every file checked, old folder removed ({size / 1e9:.0f} GB freed)")
        state["move_home"] = None
        state["storage"] = storage_report()
        return True
    except Exception as e:  # noqa: BLE001
        move_stage("failed", to=ROOT[:1], error=f"running fine, but the old copy stays for now: {str(e)[:200]}")
        return False


def pull_pending() -> None:
    """New home's first start: download the required models the drive didn't have, then the image set."""
    todo_file = os.path.join(HERE, "logs", "pull-these.txt")
    if not os.path.exists(todo_file):
        return
    time.sleep(60)
    # Kit 1.9.4: every AI model now downloads here, so keep going past one that fails and try the
    # failed ones again every 10 minutes (it used to give up until the next start).
    while True:
        try:
            with open(todo_file, encoding="utf-8") as f:
                todo = [ln.strip() for ln in f if ln.strip()]
        except OSError:
            return
        failed: list[str] = []
        for n, m in enumerate(todo, 1):
            log(f"Downloading model {m}")
            state["move_home"] = {"stage": "downloading AI models", "at": int(time.time()),
                                  "done": n - 1, "of": len(todo), "file": m}
            try:
                req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/pull", method="POST",
                                             data=json.dumps({"model": m, "stream": False}).encode(),
                                             headers={"Content-Type": "application/json"})
                urllib.request.urlopen(req, timeout=6 * 3600).read()
            except Exception as e:  # noqa: BLE001
                log(f"Download of {m} failed (tries again in 10 minutes): {e}")
                failed.append(m)
        with open(todo_file, "w", encoding="utf-8") as f:
            f.write("".join(m + "\n" for m in failed))
        if not failed:
            break
        state["move_home"] = {"stage": "waiting", "at": int(time.time()),
                              "error": f"{len(failed)} model download(s) failed, trying again in 10 minutes"}
        time.sleep(600)
    state["move_home"] = None
    models = os.path.join(ROOT, "ComfyUI_windows_portable", "ComfyUI", "models")
    if IS_WIN and not all(os.path.exists(os.path.join(models, s, n)) for s, n in REQUIRED_IMAGES):
        log("Downloading the Z-Image Turbo image models")
        subprocess.run(["cmd", "/c", os.path.join(HERE, "get-comfy-models.bat"), models],
                       capture_output=True, timeout=6 * 3600, creationflags=0x08000000)
    try:
        os.remove(todo_file)
    except OSError:
        pass



# ── ComfyUI custom nodes on the new home (kit 1.9.2): fresh, newest versions, never copied old ones ──
MANAGER_URL = "https://github.com/Comfy-Org/ComfyUI-Manager"
MANAGER_REF = "4.7"  # pinned (kit 1.9.30)
COMFY_NODES = ("ComfyUI_windows_portable", "ComfyUI", "custom_nodes")


def github_zip(url: str, ref: str = "HEAD") -> str | None:
    m = re.search(r"github\.com[/:]([\w.-]+)/([\w.-]+?)(?:\.git)?/?$", url.strip())
    if not m or not re.fullmatch(r"[\w.-]{1,64}", ref):
        return None
    return f"https://github.com/{m.group(1)}/{m.group(2)}/archive/{ref}.zip"


def git_head(path: str) -> str | None:
    """The commit a node's git folder is on (kit 1.9.30: reinstalled at that exact commit, never the newest). Tested."""
    g = os.path.join(path, ".git")
    try:
        with open(os.path.join(g, "HEAD"), encoding="utf-8") as f:
            head = f.read().strip()
        if re.fullmatch(r"[0-9a-f]{40}", head):
            return head
        ref = head[5:].strip() if head.startswith("ref:") else ""
        if not re.fullmatch(r"refs/[\w./-]+", ref) or ".." in ref:
            return None
        try:
            with open(os.path.join(g, *ref.split("/")), encoding="utf-8") as f:
                sha = f.read().strip()
            return sha if re.fullmatch(r"[0-9a-f]{40}", sha) else None
        except OSError:
            with open(os.path.join(g, "packed-refs"), encoding="utf-8") as f:
                for line in f:
                    parts = line.split()
                    if len(parts) == 2 and parts[1] == ref and re.fullmatch(r"[0-9a-f]{40}", parts[0]):
                        return parts[0]
    except OSError:
        return None
    return None


def git_remote(path: str) -> str | None:
    try:
        with open(os.path.join(path, ".git", "config"), encoding="utf-8", errors="replace") as f:
            m = re.search(r"^\s*url\s*=\s*(\S+)", f.read(), re.M)
    except OSError:
        return None
    return m.group(1) if m and github_zip(m.group(1)) else None


def node_sources(src_root: str) -> list[tuple[str, str | None, str]]:
    """(folder, GitHub URL or None, path) for each custom node installed on the drive."""
    cn = os.path.join(src_root, *COMFY_NODES)
    try:
        names = sorted(os.listdir(cn))
    except OSError:
        return []
    out = []
    for name in names:
        p = os.path.join(cn, name)
        if os.path.isdir(p) and not name.startswith(("__", ".")) and not name.endswith(".disabled"):
            out.append((name, git_remote(p), p))
    return out


def unzip_stripped(data: bytes, target: str) -> None:
    """Unpack a GitHub archive without its top folder (repo-HEAD/) into target."""
    import io
    import zipfile
    tmp = target + ".part"
    shutil.rmtree(tmp, ignore_errors=True)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        for info in z.infolist():
            rel = info.filename.split("/", 1)[1] if "/" in info.filename else ""
            if not rel or info.is_dir() or ".." in rel.split("/"):
                continue
            out = os.path.join(tmp, *rel.split("/"))
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "wb") as f:
                f.write(z.read(info))
    os.replace(tmp, target)


def install_custom_nodes(src_root: str | None, dst_root: str, fetch=fetch_bytes, pip=True) -> list[str]:
    """Fresh copy from GitHub of each node the drive has, at the exact commit it was on (kit 1.9.30), plus
    ComfyUI-Manager at a pinned version; nodes with no known commit are copied as they are. Requirements go into ComfyUI's own Python. Skips ones there."""
    dst = os.path.join(dst_root, *COMFY_NODES)
    os.makedirs(dst, exist_ok=True)
    items = node_sources(src_root) if src_root else []
    if not any(n.lower() == "comfyui-manager" for n, _, _ in items):
        items.append(("ComfyUI-Manager", MANAGER_URL, ""))
    py = os.path.join(dst_root, "ComfyUI_windows_portable", "python_embeded", "python.exe")
    done = []
    for name, url, path in items:
        target = os.path.join(dst, name)
        if os.path.exists(target):
            continue
        try:
            ref = MANAGER_REF if not path else git_head(path)
            if url and ref:
                unzip_stripped(fetch(github_zip(url, ref)), target)  # type: ignore[arg-type]
            elif path:  # no known commit: the copy that's there, as it is (never an unpinned newest)
                shutil.copytree(path, target, ignore=shutil.ignore_patterns("__pycache__", ".git"))
            else:
                continue
            req = os.path.join(target, "requirements.txt")
            if pip and os.path.exists(req) and os.path.exists(py):
                subprocess.run([py, "-s", "-m", "pip", "install", "-r", req], capture_output=True, timeout=1800,
                               creationflags=0x08000000 if IS_WIN else 0)
            done.append(name)
        except Exception as e:  # noqa: BLE001
            log(f"Custom node {name} didn't install: {e}")
    if done:
        log(f"ComfyUI custom nodes installed fresh: {', '.join(done)}")
    return done


def is_home_root(root: str = ROOT) -> bool:
    return os.path.normcase(root).rstrip("\\/").endswith(os.path.normcase(os.path.join(*HOME_SUB)))


def find_drive_root() -> str | None:
    """The OG-BOT drive, if one is plugged in (its OFFLINE AI folder has ComfyUI's custom nodes)."""
    for letter in "DEFGHIJKLMNOPQRSTUVWXYZ":
        r = os.path.join(letter + ":" + os.sep, "OFFLINE AI")
        if os.path.isdir(os.path.join(r, *COMFY_NODES)) and os.path.normcase(r) != os.path.normcase(ROOT):
            return r
    return None


def nodes_loop() -> None:
    """On the Pocket 4 home, once: bring the custom nodes over fresh, then restart ComfyUI to load them."""
    marker = os.path.join(HERE, "logs", "nodes-done")
    if not IS_WIN or not is_home_root() or os.path.exists(marker) or not comfy_installed():
        return
    time.sleep(90)
    if install_custom_nodes(find_drive_root(), ROOT):
        subprocess.run(["powershell", "-NoProfile", "-Command",
                        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and "
                        f"$_.CommandLine.Contains('main.py') -and $_.ExecutablePath -and $_.ExecutablePath.StartsWith('{ROOT.replace(chr(39), chr(39) * 2)}') }} | "
                        "ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"],
                       capture_output=True, timeout=60, creationflags=0x08000000)  # the keeper starts it again
    os.makedirs(os.path.dirname(marker), exist_ok=True)
    with open(marker, "w", encoding="utf-8") as f:
        f.write(str(int(time.time())))


def main() -> None:
    global repair
    cfg = load_config()
    if "--forge" in sys.argv:  # the FORGE ON / FORGE OFF desktop switches
        i = sys.argv.index("--forge")
        forge_cli((sys.argv[i + 1] if len(sys.argv) > i + 1 else "on").lower() != "off")
        return
    if "--switch-to" in sys.argv:
        switch_helper(sys.argv[sys.argv.index("--switch-to") + 1])
        return
    if "--move-home" in sys.argv:  # setup option P: the same move, in a window, without the machine check
        state["hardware"] = scan_hardware()
        home = home_dir(cfg)
        print(f"  Moving OG BOT to {home} (only the models it uses; fresh engines) ...")
        ok = move_home(cfg, home, say=lambda m: print("  " + m, flush=True))
        print("  Done: the Pocket 4 runs from there now." if ok else f"  Stopped: {state.get('move_home')}. Run it again.")
        sys.exit(0 if ok else 1)
    # Take the port first: a second copy (setup and the watcher both starting the hub) must quit
    # here, before it opens a tunnel and saves an address that dies with it (kit 1.8.3 did that).
    try:
        server = bind_server(make_handler(cfg))
    except OSError:
        log(f"Port {PORT} busy: the drive server is already running")
        return
    _running["server"] = server
    if SelfRepair:
        repair = SelfRepair(HERE, ROOT, cfg, log)
        threading.Thread(target=repair_loop, daemon=True).start()
    log(f"OG-BOT drive server {VERSION} · {ROOT}")
    state["hardware"] = scan_hardware()
    state["tier"] = state["hardware"]["tier"]
    if forge_is_off():
        log("Forge is OFF (game mode): the AI stays off until FORGE ON (restarts keep it off)")
        set_power("handheld")
    else:
        set_power(state["tier"])
        start_engines(state["tier"])
        share_ai_if_docked(state["tier"])
        threading.Thread(target=warm_up, daemon=True).start()
    threading.Thread(target=pocket_tidy, daemon=True).start()
    threading.Thread(target=online_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=dock_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=brain_loop, daemon=True).start()
    threading.Thread(target=worker_loop, daemon=True).start()
    if IS_WIN:
        threading.Thread(target=sign_in_loop, daemon=True).start()
    threading.Thread(target=idle_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=comfy_watch_loop, daemon=True).start()
    threading.Thread(target=comfy_keeper_loop, daemon=True).start()
    threading.Thread(target=inbox_loop, daemon=True).start()
    threading.Thread(target=apps_keeper_loop, daemon=True).start()
    threading.Thread(target=home_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=smooth_loop, daemon=True).start()
    threading.Thread(target=beast_loop, daemon=True).start()
    threading.Thread(target=media_loop, daemon=True).start()
    threading.Thread(target=print_test_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=private_inbox_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=pull_pending, daemon=True).start()
    threading.Thread(target=nodes_loop, daemon=True).start()
    threading.Thread(target=intel_cleanup, daemon=True).start()
    threading.Thread(target=remove_ollama_app_loop, daemon=True).start()
    threading.Thread(target=storage_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=disk_map_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=clear_loop, args=(cfg,), daemon=True).start()
    if IS_WIN:
        threading.Thread(target=cards_loop, daemon=True).start()
    threading.Thread(target=awake_loop, daemon=True).start()
    threading.Thread(target=print_resume, daemon=True).start()
    threading.Thread(target=jobs_loop, daemon=True).start()
    if cfg.get("home_link", True):
        threading.Thread(target=lan_door_loop, args=(cfg,), daemon=True).start()
        threading.Thread(target=lan_beacon_loop, args=(cfg,), daemon=True).start()
    log(f"Studio link: http://127.0.0.1:{PORT}/og/status")
    server.serve_forever()


if __name__ == "__main__":
    main()
