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
import ctypes
import http.client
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
import zipfile
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

VERSION = "1.7.0"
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
ROSTER = {
    "ultra": CORE + ["phi4:14b", "gemma4:12b", "llama3.2-vision:11b"],
    "handheld": CORE + ["qwen2.5-coder:7b", "qwen2.5:7b", "deepseek-r1:8b", "hermes3:8b", "nomic-embed-text:latest"],
}
MAX_PARAMS_B = 14

ALLOWED_ORIGINS = re.compile(
    r"^(https://offline\.ogbot\.co\.uk|https://[a-z0-9-]+\.lovable\.app|http://(localhost|127\.0\.0\.1)(:\d+)?)$"
)

sys.path.insert(0, HERE)
try:
    from og_self_repair import SelfRepair  # OG BOT fixes the app it lives in
except Exception:  # noqa: BLE001
    SelfRepair = None  # type: ignore[assignment,misc]
repair = None  # set in main()

state: dict = {"hardware": {}, "tier": "handheld", "public_url": None, "online": False,
               "registered": False, "remote_note": "", "last_update": None, "log": [],
               "split": {"role": None, "phase": "off", "model": None, "error": None, "helpers": []}}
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


def lan_ip() -> str | None:
    """This computer's address on the home network (no traffic is sent)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as u:
            u.connect(("192.0.2.1", 9))
            ip = u.getsockname()[0]
        return ip if is_private_ip(ip) else None
    except OSError:
        return None


def is_private_ip(ip: str) -> bool:
    return bool(re.fullmatch(r"(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+", ip or ""))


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
        "max_params_b": MAX_PARAMS_B,
        "media_render": tier == "ultra",
        "scanned_at": int(time.time()),
    }
    hw["machine"] = machine_id(hw)
    hw["lan_ip"] = lan_ip()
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
    if re.search(r"out of memory|OutOfMemory", msg, re.I):
        return "The GPU ran out of memory. Use the 8-bit Flux or Z-Image Turbo, a smaller size, or batch 1."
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


def ollama_env(tier: str) -> dict:
    """Ollama settings per tier. Ultra: big context, quantised KV cache, one 14B model at a time."""
    env = {
        "OLLAMA_HOST": f"127.0.0.1:{OLLAMA_PORT}",
        "OLLAMA_ORIGINS": "*",
        "OLLAMA_KEEP_ALIVE": "24h",
        "OLLAMA_NUM_PARALLEL": "1",
        "OLLAMA_MAX_LOADED_MODELS": "1",
    }
    if tier == "ultra":
        # Beast mode: 32k context (14B q4 ~9 GB + q8 KV ~3 GB fits the 16 GB RTX 5080), weights pinned.
        env.update({"OLLAMA_FLASH_ATTENTION": "1", "OLLAMA_KV_CACHE_TYPE": "q8_0", "OLLAMA_CONTEXT_LENGTH": "32768",
                    "OLLAMA_GPU_OVERHEAD": "268435456"})
        env.update(CUDA_ONLY)
    else:
        # Portable: the same 14B models in the 32 GB RAM (AVX-512 CPU + Radeon 890M via Vulkan).
        env.update({"OLLAMA_CONTEXT_LENGTH": "8192", "OLLAMA_IGPU_ENABLE": "1"})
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


def set_power(tier: str) -> None:
    """Beast mode docked (High performance power plan), Balanced on battery. No admin needed."""
    if not IS_WIN:
        return
    try:
        subprocess.run(["powercfg", "/setactive", POWER_PLANS["ultra" if tier == "ultra" else "handheld"]],
                       capture_output=True, timeout=10, creationflags=0x08000000)
        log("Beast mode ON: High performance power" if tier == "ultra" else "Power back to Balanced")
    except Exception as e:  # noqa: BLE001
        log(f"Couldn't change the power plan: {e}")


def restart_ollama(tier: str) -> None:
    """The dock changed: restart Ollama so its new settings (beast mode or portable) apply."""
    if IS_WIN:
        subprocess.run(["taskkill", "/im", "ollama.exe", "/f"], capture_output=True, timeout=15,
                       creationflags=0x08000000)
    for _ in range(20):
        if not port_open(OLLAMA_PORT):
            break
        time.sleep(0.5)


def start_engines(tier: str) -> None:
    if port_open(OLLAMA_PORT):
        log("Ollama already running (restart it to apply the tier settings)")
    else:
        exe = find_exe(os.path.join(ROOT, "ollama", "bin", "ollama.exe"), "ollama") or find_exe(
            os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe"), "ollama")
        if exe:
            spawn([exe, "serve"], None, ollama_env(tier), "ollama.log")
            log(f"Started Ollama ({tier} settings)")
        else:
            log("Ollama not found in OFFLINE AI\\ollama\\bin or PATH")
    if port_open(COMFY_PORT):
        return
    if tier != "ultra":
        log("Portable mode: ComfyUI (heavy video/image rendering) waits for the RTX 5080 dock")
        return
    # Beast mode: keep the models in the RTX 5080's VRAM between renders.
    args = ["--listen", "127.0.0.1", "--port", str(COMFY_PORT), "--enable-cors-header", "*", "--highvram"]
    portable = os.path.join(ROOT, "ComfyUI_windows_portable")
    if os.path.exists(os.path.join(portable, "python_embeded", "python.exe")):
        spawn([os.path.join(portable, "python_embeded", "python.exe"), "-s", os.path.join("ComfyUI", "main.py"),
               "--windows-standalone-build", *args], portable, CUDA_ONLY, "comfyui.log")
        log("Started ComfyUI (portable)")
    elif os.path.exists(os.path.join(ROOT, "ComfyUI", "main.py")):
        spawn([sys.executable, "main.py", *args], os.path.join(ROOT, "ComfyUI"), CUDA_ONLY, "comfyui.log")
        log("Started ComfyUI")


WARM_MODEL = "qwen2.5-coder:14b"


def pick_warm_model(installed: list[str], preferred: str = WARM_MODEL) -> str | None:
    """The model to load into memory at start: the default coder if installed, else the best coder."""
    norm = lambda t: t if ":" in t else f"{t}:latest"  # noqa: E731
    have = {norm(i) for i in installed}
    for cand in (preferred, "qwen2.5-coder:7b", "qwen2.5-coder:latest"):
        if norm(cand) in have:
            return cand
    return next((i for i in installed if "coder" in i and not model_too_big(i)), None)


def warm_up(wait_s: int = 90) -> None:
    """Load the default coder into VRAM as soon as Ollama is up, so the first message doesn't wait for a load."""
    deadline = time.time() + wait_s
    while not port_open(OLLAMA_PORT):
        if time.time() > deadline:
            return
        time.sleep(2)
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{OLLAMA_PORT}/api/tags", timeout=10) as r:
            installed = [m["name"] for m in json.load(r).get("models", [])]
        model = pick_warm_model(installed)
        if not model:
            return
        req = urllib.request.Request(f"http://127.0.0.1:{OLLAMA_PORT}/api/generate", method="POST",
                                     data=json.dumps({"model": model, "keep_alive": "24h"}).encode(),
                                     headers={"Content-Type": "application/json"})
        t0 = time.time()
        with urllib.request.urlopen(req, timeout=300) as r:
            r.read()
        log(f"Warmed up {model} in {time.time() - t0:.1f}s (stays loaded 24h)")
    except Exception as e:  # noqa: BLE001
        log(f"Warm-up skipped: {e}")


# ── 3. HTTP front door ─────────────────────────────────────────────────────────
def origin_allowed(origin: str | None) -> bool:
    return bool(origin and ALLOWED_ORIGINS.match(origin))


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
    _token_cache[token] = (email, now + 300)
    return email


def make_handler(cfg: dict):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = f"OG-BOT-Drive/{VERSION}"

        def log_message(self, fmt, *args):  # quiet
            pass

        def cors(self):
            origin = self.headers.get("Origin")
            if origin_allowed(origin):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
                self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-OG-Split")
                self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
                self.send_header("Access-Control-Allow-Private-Network", "true")

        def reply(self, code: int, body: dict):
            data = json.dumps(body).encode()
            self.send_response(code)
            self.cors()
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_OPTIONS(self):
            self.send_response(204)
            self.cors()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def allowed(self) -> bool:
            if not is_remote(self.headers):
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

        def body_json(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 200_000:
                return {}
            try:
                return json.loads(self.rfile.read(n) or b"{}")
            except Exception:  # noqa: BLE001
                return {}

        def route(self):
            path = urlsplit(self.path).path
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
            if path.startswith("/og/split"):
                if not self.allowed():
                    return
                b = self.body_json() if self.command == "POST" else {}
                if path == "/og/split" and self.command == "GET":
                    self.reply(200, split_status())
                elif path == "/og/split/helper" and self.command == "POST":
                    if b.get("on", True):
                        self.reply(200, start_helper(str(b.get("tag") or "") or None))
                    else:
                        stop_split("helper")
                        self.reply(200, {"ok": True})
                elif path == "/og/split/start" and self.command == "POST":
                    self.reply(200, start_main(str(b.get("model", "")), [str(h) for h in b.get("helpers") or []],
                                               int(b.get("ctx") or 8192)))
                elif path == "/og/split/stop" and self.command == "POST":
                    stop_split("main")
                    self.reply(200, {"ok": True})
                else:
                    self.reply(404, {"error": "not found"})
                return
            if path.startswith("/split/"):
                if self.allowed():
                    self.split_chat(path[len("/split"):])
                return
            if path == "/og/status":
                if self.command == "GET" and self.allowed():
                    self.reply(200, status_body())
                return
            for prefix, port in (("/ollama", OLLAMA_PORT), ("/comfy", COMFY_PORT)):
                if path == prefix or path.startswith(prefix + "/"):
                    if self.allowed():
                        self.proxy(port, self.path[len(prefix):] or "/")
                    return
            self.reply(404, {"error": "not found"})

        do_GET = do_POST = do_DELETE = route

        def split_chat(self, target: str):
            """Ollama-style chat for the split model, so every tool works unchanged."""
            sp = state["split"]
            if target == "/api/tags":
                models = [{"name": sp["model"], "model": sp["model"]}] if sp["phase"] == "running" else []
                self.reply(200, {"models": models})
                return
            if target not in ("/api/chat", "/api/generate") or self.command != "POST":
                self.reply(404, {"error": "not found"})
                return
            if sp["phase"] != "running":
                self.reply(503, {"error": "The split model isn't running. Start it in Machines."})
                return
            body = self.body_json()
            gen = target == "/api/generate"
            req = ollama_to_openai(body, gen)
            name = sp["model"] or "split"
            try:
                conn = http.client.HTTPConnection("127.0.0.1", SPLIT_PORT, timeout=900)
                conn.request("POST", "/v1/chat/completions", json.dumps(req).encode(), {"Content-Type": "application/json"})
                resp = conn.getresponse()
            except OSError:
                self.reply(502, {"error": "llama.cpp isn't answering"})
                return
            if resp.status != 200:
                self.reply(502, {"error": f"llama.cpp error {resp.status}: {resp.read(300).decode('utf-8', 'replace')}"})
                return
            if not req["stream"]:
                d = json.loads(resp.read() or b"{}")
                text = ((d.get("choices") or [{}])[0].get("message") or {}).get("content", "")
                self.reply(200, json.loads(openai_piece_to_ollama(text, name, gen, True)))
                return
            self.send_response(200)
            self.cors()
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()

            def send(b: bytes):
                self.wfile.write(b"%x\r\n%s\r\n" % (len(b), b))
                self.wfile.flush()
            try:
                for raw in resp:
                    line = raw.decode("utf-8", "replace").strip()
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        piece = ((json.loads(data).get("choices") or [{}])[0].get("delta") or {}).get("content") or ""
                    except ValueError:
                        continue
                    if piece:
                        send(openai_piece_to_ollama(piece, name, gen, False))
                send(openai_piece_to_ollama("", name, gen, True))
                self.wfile.write(b"0\r\n\r\n")
            except (BrokenPipeError, ConnectionResetError):
                pass
            finally:
                conn.close()

        def proxy(self, port: int, target: str):
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length else None
            if port == OLLAMA_PORT and body and self.command == "POST" and target.startswith("/api/pull"):
                try:
                    name = json.loads(body).get("model") or json.loads(body).get("name") or ""
                    split_ok = self.headers.get("X-OG-Split") == "1" and not model_too_big(name, SPLIT_MAX_B)
                    if model_too_big(name) and not split_ok:
                        self.reply(403, {"error": f"{name} is over the {MAX_PARAMS_B}B limit for 16 GB VRAM"})
                        return
                except Exception:  # noqa: BLE001
                    pass
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=900)
                conn.request(self.command, target, body,
                             {"Content-Type": self.headers.get("Content-Type", "application/json")})
                resp = conn.getresponse()
            except OSError:
                self.reply(502, {"error": "engine not running"})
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
            except (BrokenPipeError, ConnectionResetError):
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


# ── 5. split one big model across machines (llama.cpp RPC, experimental) ───────
SPLIT_PORT = 11600          # llama-server on the GPU machine (local only)
RPC_PORT = 50052            # rpc-server on the helper machine (home network only)
LLAMA_RELEASES = "https://api.github.com/repos/ggml-org/llama.cpp/releases"
SPLIT_MAX_B = 32            # biggest model the split may load (normal use keeps the 14B limit)
_split_procs: dict[str, subprocess.Popen] = {}


def ollama_models_dir() -> str:
    for d in (os.environ.get("OLLAMA_MODELS"), os.path.join(ROOT, "ollama", "models"),
              os.path.join(os.path.expanduser("~"), ".ollama", "models")):
        if d and os.path.isdir(d):
            return d
    return os.path.join(ROOT, "ollama", "models")


def ollama_blob(name: str, models_dir: str | None = None) -> str | None:
    """The GGUF file Ollama keeps for a model (llama.cpp reads it as-is, nothing to download)."""
    base = models_dir or ollama_models_dir()
    name = name.strip()
    model, _, tag = name.partition(":")
    parts = model.split("/")
    host = "registry.ollama.ai"
    if len(parts) == 3:
        host, ns, repo = parts
    elif len(parts) == 2:
        ns, repo = parts
    else:
        ns, repo = "library", parts[0]
    if not re.fullmatch(r"[\w.-]+", ns + repo + host + (tag or "latest")):
        return None
    manifest = os.path.join(base, "manifests", host, ns, repo, tag or "latest")
    try:
        with open(manifest, encoding="utf-8") as f:
            layers = json.load(f).get("layers", [])
    except Exception:  # noqa: BLE001
        return None
    for layer in layers:
        if layer.get("mediaType") == "application/vnd.ollama.image.model":
            blob = os.path.join(base, "blobs", str(layer.get("digest", "")).replace(":", "-"))
            return blob if os.path.isfile(blob) else None
    return None


def pick_llama_asset(assets: list[dict], kind: str) -> dict | None:
    """Windows build: Vulkan for the RTX 5080 machine, plain CPU for the helper's RAM."""
    want = r"bin-win-vulkan-x64\.zip$" if kind == "gpu" else r"bin-win-cpu-x64\.zip$"
    return next((a for a in assets if re.search(want, a.get("name", ""))), None)


def ensure_llama(kind: str, tag: str | None = None) -> tuple[str | None, str | None]:
    """(folder with llama-server.exe / rpc-server.exe, release tag). Downloads once, kept on the drive.
    Both machines must use the same release, so the helper is given the main machine's tag."""
    root = os.path.join(ROOT, "llama.cpp")
    if tag:
        have = os.path.join(root, f"{tag}-{kind}")
        if os.path.isdir(have):
            return have, tag
    url = f"{LLAMA_RELEASES}/tags/{tag}" if tag else f"{LLAMA_RELEASES}/latest"
    if not tag and os.path.isdir(root):
        local = sorted((d for d in os.listdir(root) if d.endswith(f"-{kind}")), reverse=True)
        if local:
            return os.path.join(root, local[0]), local[0][: -len(kind) - 1]
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "og-drive"}), timeout=30) as r:
            rel = json.load(r)
        asset = pick_llama_asset(rel.get("assets", []), kind)
        if not asset:
            raise RuntimeError("no Windows build in that release")
        tag = str(rel["tag_name"])
        dest = os.path.join(root, f"{tag}-{kind}")
        os.makedirs(dest, exist_ok=True)
        zpath = dest + ".zip"
        log(f"Downloading llama.cpp {tag} ({kind}, official release, one time)...")
        urllib.request.urlretrieve(asset["browser_download_url"], zpath)
        with zipfile.ZipFile(zpath) as z:
            for m in z.namelist():
                if os.path.isabs(m) or ".." in m.replace("\\", "/").split("/"):
                    continue
                z.extract(m, dest)
        os.remove(zpath)
        return dest, tag
    except Exception as e:  # noqa: BLE001
        log(f"Couldn't get llama.cpp: {e}")
        return None, None


def find_in(folder: str, exe: str) -> str | None:
    for dirpath, _, files in os.walk(folder):
        if exe in files:
            return os.path.join(dirpath, exe)
    return None


def split_status() -> dict:
    sp = state["split"]
    for role, p in list(_split_procs.items()):
        if p.poll() is not None:
            _split_procs.pop(role, None)
            if role == "main" and sp["phase"] in ("loading", "running"):
                sp.update(phase="error", error="llama.cpp stopped. If the helper's firewall asked, press Allow, then start again.")
            if role == "helper" and sp["role"] == "helper":
                sp.update(phase="off")
    return {**sp, "lan_ip": state["hardware"].get("lan_ip"), "rpc_port": RPC_PORT,
            "helper_on": "helper" in _split_procs}


def stop_split(role: str) -> None:
    p = _split_procs.pop(role, None)
    if p and p.poll() is None:
        p.terminate()
    if state["split"]["role"] == role:
        state["split"].update(role=None, phase="off", model=None, error=None, helpers=[])


def start_helper(tag: str | None) -> dict:
    """Helper machine: lend this computer's RAM to the GPU machine over the home network."""
    ip = state["hardware"].get("lan_ip") or lan_ip()
    if not ip:
        return {"ok": False, "error": "This computer isn't on a home network (no local address)."}
    if "helper" in _split_procs and _split_procs["helper"].poll() is None:
        return {"ok": True, "host": ip, "port": RPC_PORT}
    folder, tag = ensure_llama("cpu", tag)
    exe = folder and find_in(folder, "rpc-server.exe")
    if not exe:
        return {"ok": False, "error": "llama.cpp's rpc-server isn't available on this computer."}
    # Bound to the home-network address only (never the internet). No password: home Wi-Fi only.
    _split_procs["helper"] = subprocess.Popen([exe, "-H", ip, "-p", str(RPC_PORT)],
                                              creationflags=0x08000000 if IS_WIN else 0)
    state["split"].update(role="helper", phase="running", error=None, model=None)
    log(f"Lending RAM to the RTX 5080 machine at {ip}:{RPC_PORT} (llama.cpp {tag})")
    return {"ok": True, "host": ip, "port": RPC_PORT, "tag": tag}


def start_main(model: str, helpers: list[str], ctx: int = 8192) -> dict:
    """GPU machine: run one model across the RTX 5080 and the helpers' RAM."""
    if not re.fullmatch(r"[\w./:-]{1,80}", model or ""):
        return {"ok": False, "error": "Pick a model."}
    m = re.search(r":(\d+(?:\.\d+)?)b\b", model.lower())
    if m and float(m.group(1)) > SPLIT_MAX_B:
        return {"ok": False, "error": f"Up to {SPLIT_MAX_B}B models can be split."}
    good = [h for h in helpers if re.fullmatch(r"[\d.]+:\d{2,5}", h) and is_private_ip(h.split(":")[0])]
    if not good:
        return {"ok": False, "error": "No helper machine on your home network."}
    blob = ollama_blob(model)
    if not blob:
        return {"ok": False, "error": f"{model} isn't downloaded on this machine yet. Get it in Models first."}
    stop_split("main")
    sp = state["split"]
    sp.update(role="main", phase="loading", model=model, error=None, helpers=good)

    def run():
        folder, tag = ensure_llama("gpu", sp.get("tag"))
        exe = folder and find_in(folder, "llama-server.exe")
        if not exe:
            sp.update(phase="error", error="Couldn't get llama.cpp on this machine (needs internet once).")
            return
        sp["tag"] = tag
        _split_procs["main"] = subprocess.Popen(
            [exe, "-m", blob, "--rpc", ",".join(good), "-ngl", "999", "-c", str(ctx), "--jinja",
             "--host", "127.0.0.1", "--port", str(SPLIT_PORT)],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=0x08000000 if IS_WIN else 0)
        log(f"Splitting {model} across the RTX 5080 and {', '.join(good)}")
        for _ in range(900):
            if sp["phase"] != "loading" or "main" not in _split_procs:
                return
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{SPLIT_PORT}/health", timeout=3) as r:
                    if r.status == 200:
                        sp["phase"] = "running"
                        log(f"{model} is ready across both machines")
                        return
            except Exception:  # noqa: BLE001
                pass
            if _split_procs["main"].poll() is not None:
                sp.update(phase="error", error="llama.cpp stopped while loading: the helper may be off or its firewall blocked it.")
                return
            time.sleep(2)
        sp.update(phase="error", error="Loading took over 30 minutes.")
    threading.Thread(target=run, daemon=True).start()
    return {"ok": True}


def ollama_to_openai(body: dict, generate: bool) -> dict:
    """Ollama /api/chat or /api/generate request -> llama-server's /v1/chat/completions."""
    msgs = body.get("messages") or []
    if generate:
        msgs = ([{"role": "system", "content": body["system"]}] if body.get("system") else []) + \
               [{"role": "user", "content": str(body.get("prompt", ""))}]
    out: dict = {"messages": [{"role": m.get("role", "user"), "content": m.get("content", "")} for m in msgs],
                 "stream": body.get("stream", True) is not False}
    opts = body.get("options") or {}
    for k_in, k_out in (("temperature", "temperature"), ("top_p", "top_p"), ("num_predict", "max_tokens"), ("seed", "seed")):
        if k_in in opts:
            out[k_out] = opts[k_in]
    if body.get("format") == "json":
        out["response_format"] = {"type": "json_object"}
    return out


def openai_piece_to_ollama(piece: str, model: str, generate: bool, done: bool) -> bytes:
    msg = {"model": model, "done": done}
    if generate:
        msg["response"] = piece
    else:
        msg["message"] = {"role": "assistant", "content": piece}
    return (json.dumps(msg) + "\n").encode()


def model_too_big(name: str, limit: float | None = None) -> bool:
    m = re.search(r":(\d+(?:\.\d+)?)b\b", name.lower())
    return bool(m and float(m.group(1)) > (MAX_PARAMS_B if limit is None else limit))


def machine_id(hw: dict) -> str:
    """Which of the owner's computers this is: the always-on Intel PC, or the GPD Pocket 4
    (Ryzen 9, 32 GB; docked to the RTX 5080 eGPU at home). og-drive.json "machine" overrides."""
    want = str(load_config().get("machine") or "").strip().lower()
    if re.fullmatch(r"[a-z0-9-]{1,32}", want):
        return want
    return "intel" if re.search(r"intel", str(hw.get("cpu") or ""), re.I) else "pocket"


def status_body() -> dict:
    return {"ok": True, "version": VERSION, "hardware": state["hardware"], "tier": state["tier"],
            "roster": ROSTER[state["tier"]],
            "services": {"ollama": port_open(OLLAMA_PORT), "comfyui": port_open(COMFY_PORT)},
            "beast": state["tier"] == "ultra",
            "online": state["online"], "public_url": state["public_url"], "registered": state["registered"],
            "remote_note": state["remote_note"], "split": split_status(),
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
    body = json.dumps({"p_key": cfg["drive_key"], "p_url": state["public_url"], "p_hardware": state["hardware"],
                       "p_machine": state["hardware"].get("machine") or "primary"}).encode()
    req = urllib.request.Request(f"{cfg['supabase_url']}/rest/v1/rpc/register_drive", data=body, method="POST",
                                 headers={"apikey": cfg["supabase_key"], "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            ok = json.load(r) is True
        state["registered"] = ok
        state["remote_note"] = "" if ok else "key_rejected"
        log("Remote access ON: the studio can reach this drive from any device" if ok else "Pairing key rejected: pair this machine again")
    except Exception as e:  # noqa: BLE001
        state["remote_note"] = "register_failed"
        log(f"Registration failed: {e}")


TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")


CLOUDFLARED_URL = "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe"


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
    p = subprocess.Popen([exe, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{PORT}"],
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                         creationflags=0x08000000 if IS_WIN else 0)

    def reader():
        for line in p.stdout:  # type: ignore[union-attr]
            m = TUNNEL_URL.search(line)
            if m and m.group(0) != state["public_url"]:
                state["public_url"] = m.group(0)
                log(f"Tunnel up: {state['public_url']}")
                register(cfg)
    threading.Thread(target=reader, daemon=True).start()
    return p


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
    todo = [m for m in dict.fromkeys(ROSTER["ultra"] + ROSTER["handheld"]) if norm(m) in {norm(i) for i in installed} and not model_too_big(m)]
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


def online_loop(cfg: dict) -> None:
    tunnel: subprocess.Popen | None = None
    updated = False
    while True:
        up = internet(cfg)
        if up != state["online"]:
            log("Internet available" if up else "Offline: everything keeps working locally")
        state["online"] = up
        if up and cfg.get("remote", True) and (tunnel is None or tunnel.poll() is not None):
            state["public_url"], state["registered"] = None, False
            tunnel = run_tunnel(cfg)
        if up and cfg.get("auto_update_models", True) and not updated and port_open(OLLAMA_PORT):
            updated = True
            threading.Thread(target=update_models, daemon=True).start()
        time.sleep(30)


def repair_loop() -> None:
    while True:
        time.sleep(60)
        if repair and port_open(OLLAMA_PORT):
            try:
                repair.tick()
            except Exception as e:  # noqa: BLE001
                log(f"Self-repair error: {e}")


def dock_loop(cfg: dict) -> None:
    """The RTX 5080 comes and goes with the Pocket 4's dock: re-check every minute so the studio
    shows the GPU live, and start ComfyUI as soon as it's docked."""
    while True:
        time.sleep(60)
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


def main() -> None:
    global repair
    cfg = load_config()
    if SelfRepair:
        repair = SelfRepair(HERE, ROOT, cfg, log)
        threading.Thread(target=repair_loop, daemon=True).start()
    log(f"OG-BOT drive server {VERSION} · {ROOT}")
    state["hardware"] = scan_hardware()
    state["tier"] = state["hardware"]["tier"]
    set_power(state["tier"])
    start_engines(state["tier"])
    threading.Thread(target=warm_up, daemon=True).start()
    threading.Thread(target=online_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=dock_loop, args=(cfg,), daemon=True).start()
    threading.Thread(target=comfy_watch_loop, daemon=True).start()
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), make_handler(cfg))
    except OSError:
        log(f"Port {PORT} busy: the drive server is probably already running")
        return
    log(f"Studio link: http://127.0.0.1:{PORT}/og/status")
    server.serve_forever()


if __name__ == "__main__":
    main()
