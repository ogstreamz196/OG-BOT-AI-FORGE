"""
OG BOT job inbox (kit 1.9.31; the owner, 2026-12-24: "Intel should receive every job and hold it in a queue to
distribute it to gpu when docked"; outsourcing: "Wait for the dock").

The always-on Intel PC keeps the GPU jobs the studio sends while the RTX 5080 isn't available, and hands them to the
docked machine over the home Wi-Fi as soon as it can take them: oldest first, one at a time. Nothing goes to a paid
service. Once handed over, the GPU machine's own job history follows the job to the end (og_jobs.py), so it shows in
Jobs on every device like any other.

The drive server loads this file. Jobs live in logs/queue/<id>.json; the photos are dropped once a job is handed over
(a job that couldn't be handed over keeps them, for Retry). Every hand-over carries the job's id as `request`, so the
GPU machine starts it only once even when its answer is lost and the same job is sent again (Forge #46).
"""
import base64
import json
import os
import re
import threading
import time
import uuid

QUEUE_MAX = 30           # waiting jobs at once
KEEP_DONE = 40           # finished entries kept to look back on
TRIES_MAX = 3            # hand-over attempts before a job is marked failed
PHOTO_MAX = 25_000_000   # bytes per photo
KINDS = ("print",)
STATES = ("waiting", "sending", "sent", "failed", "cancelled")
PHOTO_NAME = re.compile(r"og-print-[a-z0-9]{4,16}-[a-z]{2,12}\.png")
JOB_ID = re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}")


def clean_job(body) -> tuple:
    """(job, error) for a job the studio sends. Only Print 3D for now. Pure + tested."""
    if not isinstance(body, dict):
        return None, "send a job"
    if body.get("kind") not in KINDS:
        return None, "kind must be print"
    photos, make = body.get("photos"), body.get("make")
    if not isinstance(photos, list) or not 1 <= len(photos) <= 6:
        return None, "send 1 to 6 photos"
    if not isinstance(make, dict) or not isinstance(make.get("photos"), list):
        return None, "the job's plan is missing"
    names = set()
    for p in photos:
        name = str((p or {}).get("name") or "") if isinstance(p, dict) else ""
        if not PHOTO_NAME.fullmatch(name):
            return None, "a photo has an unexpected name"
        try:
            data = base64.b64decode(str(p.get("png") or ""), validate=True)
        except (ValueError, TypeError):
            return None, "a photo couldn't be read"
        if not data.startswith(b"\x89PNG") or len(data) > PHOTO_MAX:
            return None, "photos must be PNG files under 25 MB"
        names.add(name)
    wanted = {str((p or {}).get("file") or "") for p in make["photos"] if isinstance(p, dict)}
    if not wanted or not wanted <= names:
        return None, "the plan names a photo that wasn't sent"
    session = str(body.get("session") or "")[:64]
    return {"kind": body["kind"], "title": str(body.get("title") or "3D print")[:120], "session": session or None,
            "photos": [{"name": p["name"], "png": p["png"]} for p in photos], "make": make}, ""


def public(job: dict, position: int | None = None) -> dict:
    """What the studio sees of a job: never the photos. Pure + tested."""
    out = {k: job.get(k) for k in ("id", "kind", "title", "state", "note", "created", "sent_at", "sent_to", "print_id", "error")}
    if position is not None:
        out["position"] = position
    return out


def multipart(name: str, data: bytes, boundary: str | None = None) -> tuple:
    """(body, content type) of a ComfyUI /upload/image form for one photo (overwrite, so the name stays). Pure + tested."""
    b = boundary or uuid.uuid4().hex
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\n"
            f"Content-Type: image/png\r\n\r\n").encode() + data + (
            f"\r\n--{b}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{b}--\r\n").encode()
    return body, f"multipart/form-data; boundary={b}"


class JobQueue:
    def __init__(self, folder: str, log=print):
        self.dir = os.path.join(folder, "queue")
        os.makedirs(self.dir, exist_ok=True)
        self.log = log
        self.lock = threading.Lock()
        with self.lock:  # a hand-over cut off by a restart is tried again
            for j in self._all():
                if j.get("state") == "sending":
                    self._save({**j, "state": "waiting", "note": "Waiting for the RTX 5080"})

    # ── storage ──
    def _path(self, jid: str) -> str:
        return os.path.join(self.dir, jid + ".json")

    def _save(self, job: dict) -> None:
        tmp = self._path(job["id"]) + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(job, f)
        os.replace(tmp, self._path(job["id"]))

    def _load(self, jid: str) -> dict | None:
        if not JOB_ID.fullmatch(jid or ""):
            return None
        try:
            with open(self._path(jid), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def _all(self) -> list:
        jobs = []
        for name in sorted(os.listdir(self.dir)):
            if name.endswith(".json"):
                j = self._load(name[:-5])
                if j:
                    jobs.append(j)
        return sorted(jobs, key=lambda j: float(j.get("created") or 0))  # oldest first

    def _waiting(self) -> list:
        return [j for j in self._all() if j.get("state") in ("waiting", "sending")]

    def _tidy(self) -> None:
        done = [j for j in self._all() if j.get("state") in ("sent", "failed", "cancelled")]
        for j in done[:-KEEP_DONE] if len(done) > KEEP_DONE else []:
            try:
                os.remove(self._path(j["id"]))
            except OSError:
                pass

    # ── what the studio calls ──
    def add(self, body) -> tuple:
        job, err = clean_job(body)
        if not job:
            return 400, {"error": err}
        with self.lock:
            waiting = self._waiting()
            if len(waiting) >= QUEUE_MAX:
                return 429, {"error": f"{QUEUE_MAX} jobs are already waiting. Cancel one or wait for the RTX 5080."}
            jid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
            last = max((float(j.get("created") or 0) for j in waiting), default=0.0)
            job.update(id=jid, state="waiting", note="Waiting for the RTX 5080", created=max(time.time(), last + 1e-6), tries=0)
            self._save(job)
        self.log(f"Job inbox: {job['title']} is waiting for the RTX 5080 ({len(waiting) + 1} in line)")
        return 200, public(job, len(waiting) + 1)

    def list(self) -> list:
        with self.lock:
            jobs = self._all()
        line = [j["id"] for j in jobs if j.get("state") in ("waiting", "sending")]
        return [public(j, line.index(j["id"]) + 1 if j["id"] in line else None) for j in reversed(jobs)][:60]

    def cancel(self, jid: str) -> tuple:
        with self.lock:
            job = self._load(jid)
            if not job:
                return 404, {"error": "not found"}
            if job.get("state") != "waiting":
                return 409, {"error": "It's already been handed to the RTX 5080: stop it from Jobs instead."}
            job.update(state="cancelled", note="Cancelled", photos=[])
            self._save(job)
        return 200, public(job)

    def retry(self, jid: str) -> tuple:
        """A job that couldn't be handed over goes back in line, last, with its photos (Forge #46)."""
        with self.lock:
            job = self._load(jid)
            if not job:
                return 404, {"error": "not found"}
            if job.get("state") != "failed":
                return 409, {"error": "Only a job that couldn't be handed over can be tried again."}
            if not job.get("photos"):
                return 409, {"error": "This job's photos are gone (it failed on an older kit). Make it again from Print 3D."}
            last = max((float(j.get("created") or 0) for j in self._waiting()), default=0.0)
            job.update(state="waiting", note="Waiting for the RTX 5080", tries=0, error=None,
                       created=max(time.time(), last + 1e-6))
            self._save(job)
            position = len(self._waiting())
        self.log(f"Job inbox: {job['title']} is waiting again ({position} in line)")
        return 200, public(job, position)

    # ── the hand-over, called every few seconds by the drive server ──
    def tick(self, gpu, send) -> str:
        """`gpu()` -> where to send (or None while the RTX 5080 isn't ready); `send(job, where)` -> the print id there.
        Hands over the oldest waiting job. Returns what happened, for the log and tests."""
        with self.lock:
            job = next((j for j in self._all() if j.get("state") == "waiting"), None)
        if not job:
            return "empty"
        where = gpu()
        if not where:
            return "no_gpu"
        with self.lock:
            job = self._load(job["id"])
            if not job or job.get("state") != "waiting":
                return "changed"
            job.update(state="sending", note="Sending it to the RTX 5080")
            self._save(job)
        try:
            pid = send(job, where)
        except Exception as e:  # noqa: BLE001
            tries = int(job.get("tries") or 0) + 1
            failed = tries >= TRIES_MAX
            with self.lock:
                # The photos stay with a failed job (Forge #46), so Retry can send it again; _tidy drops old ones.
                job.update(tries=tries, state="failed" if failed else "waiting",
                           note="Couldn't hand it over" if failed else "Waiting for the RTX 5080",
                           error=str(e)[:300] if failed else None)
                self._save(job)
            self.log(f"Job inbox: handing over {job['title']} failed ({e})" + ("; gave up" if failed else "; will try again"))
            return "failed" if failed else "retry"
        with self.lock:
            job.update(state="sent", note=f"Running on the {where}", sent_to=str(where), sent_at=time.time(),
                       print_id=str(pid), photos=[])
            self._save(job)
            self._tidy()
        self.log(f"Job inbox: {job['title']} handed to the {where}")
        return "sent"
