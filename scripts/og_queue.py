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

Kit 1.9.50 (the owner, 2026-12-25: "Build the Forge video job inbox now"): a second kind, `video`, so a cloud Claude can
hand the Forge a picture-to-video job. Claude puts the pictures and a job.json on the repo's `forge-inbox` branch and opens
an issue labelled `forge-video`; the Intel reads the owner's open ones (`video_from_issue`, `video_job`), queues them here
and the docked Pocket makes them with its own film desk (POST /og/media/film), so they show in Jobs like any video.

One brain (the owner, 2026-12-26; docs/INTERFACE_CONTRACT.md): both PCs keep the list, and whichever leads hands the work
out, to itself too. The PCs swap `news`; the higher `rev` of a job wins. Three things keep a job from running twice:
  - every start carries `request_of(job)`, and the GPU machine takes a request once, so two leaders do no harm;
  - a job only goes back in line on the word of the machine that had it (og_jobs.outcome), never because it went quiet;
  - what's been tidied away is remembered (gone.json), so the other PC's copy can't bring it back.
Photos sit beside the job (<id>.photos), so a change of state never writes or sends them again. A PC that lacks them asks.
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
CUTS_MAX = 3             # times a job may be cut off and start again; the next one is a failure
JOB_MAX = 150_000_000    # characters of photos in one job: one message to the other PC (the kit's limit is 200 MB)
DISK_MAX = 2_000_000_000  # all photos kept; a failed job's go first, a waiting one's never
GONE_KEPT = 1000         # tidied jobs remembered
ASK_AGAIN_S = 120        # between two asks for the same photos
GRAPH_MAX = 400_000      # bytes of a queued picture's ComfyUI graph
KINDS = ("print", "video", "image")
STATES = ("waiting", "sending", "sent", "done", "failed", "cancelled")
WAITS = "Waiting for the RTX 5080"
PHOTO_NAME = re.compile(r"og-print-[a-z0-9]{4,16}-[a-z]{2,12}\.png")
VIDEO_PHOTO = re.compile(r"og-video-[a-z0-9]{4,16}-[a-z0-9-]{1,24}\.png")
IMAGE_PHOTO = re.compile(r"og-[a-z]{2,12}-[a-z0-9]{4,16}-[a-z0-9-]{1,24}\.png")
SESSION = re.compile(r"[A-Za-z0-9-]{6,64}")  # og_jobs.JOB_SID
VIDEO_SCENES = 12        # clips in one queued video
VIDEO_LABEL = "forge-video"
INBOX_REF = "forge-inbox"
INBOX_REFS = re.compile(r"forge-inbox|claude/[A-Za-z0-9._-]{1,80}")
INBOX_PATH = re.compile(r"inbox/[a-z0-9][a-z0-9-]{2,60}/job\.json")
SOURCE = re.compile(r"gh-\d{1,9}")
JOB_ID = re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}")


def clean_job(body) -> tuple:
    """(job, error) for a job the studio sends. Pure + tested."""
    if not isinstance(body, dict):
        return None, "send a job"
    if body.get("kind") not in KINDS:
        return None, "kind must be print, video or image"
    if body["kind"] != "print":
        return clean_video(body) if body["kind"] == "video" else clean_image(body)
    photos, make = body.get("photos"), body.get("make")
    if not isinstance(photos, list) or not 1 <= len(photos) <= 6:
        return None, "send 1 to 6 photos"
    if not isinstance(make, dict) or not isinstance(make.get("photos"), list):
        return None, "the job's plan is missing"
    names, err = _photos(photos, PHOTO_NAME)
    if err:
        return None, err
    wanted = {str((p or {}).get("file") or "") for p in make["photos"] if isinstance(p, dict)}
    if not wanted or not wanted <= names:
        return None, "the plan names a photo that wasn't sent"
    session = str(body.get("session") or "")[:64]
    return {"kind": body["kind"], "title": str(body.get("title") or "3D print")[:120], "session": session or None,
            "photos": [{"name": p["name"], "png": p["png"]} for p in photos], "make": make}, ""


def _photos(photos, pattern) -> tuple:
    """(set of names, error) for the photos a job carries."""
    names = set()
    for p in photos:
        name = str((p or {}).get("name") or "") if isinstance(p, dict) else ""
        if not pattern.fullmatch(name):
            return None, "a photo has an unexpected name"
        try:
            data = base64.b64decode(str(p.get("png") or ""), validate=True)
        except (ValueError, TypeError):
            return None, "a photo couldn't be read"
        if not data.startswith(b"\x89PNG") or len(data) > PHOTO_MAX:
            return None, "photos must be PNG files under 25 MB"
        names.add(name)
    return names, ""


def clean_private(body) -> tuple:
    """(job, error) for the private inbox (og_inbox.py): the same jobs, plus pictures (kit 1.9.53). Pure + tested."""
    if isinstance(body, dict) and body.get("kind") == "picture":
        return clean_picture(body)
    if isinstance(body, dict) and body.get("kind") == "image":  # a free graph is only for the owner's own studio
        return None, "kind must be print, video or picture"
    return clean_job(body)


def clean_picture(body: dict) -> tuple:
    """Pictures changed by the photo editor: each step reads the job's own photos or a picture an earlier step made. Pure + tested."""
    photos, draw = body.get("photos"), body.get("draw")
    if not isinstance(photos, list) or not 1 <= len(photos) <= 4:
        return None, "send 1 to 4 photos"
    names, err = _photos(photos, PHOTO_NAME)
    if err:
        return None, err
    if not isinstance(draw, list) or not 1 <= len(draw) <= 8:
        return None, "send 1 to 8 pictures to make"
    steps = []
    for d in draw:
        name, graph = (str(d.get("file") or ""), d.get("graph")) if isinstance(d, dict) else ("", None)
        wanted = graph_inputs(graph)
        if not PHOTO_NAME.fullmatch(name) or name in names:
            return None, "a picture has an unexpected name"
        if not wanted or any(w not in names for w in wanted):
            return None, "each picture must start from one the job has"
        names.add(name)
        steps.append({"file": name, "label": str(d.get("label") or "picture")[:40], "graphs": [graph]})
    return {"kind": "picture", "title": str(body.get("title") or "Pictures")[:120], "draw": steps,
            "photos": [{"name": p["name"], "png": p["png"]} for p in photos]}, ""


def graph_inputs(graph) -> list:
    """Every LoadImage picture a ComfyUI graph asks for. Pure + tested."""
    if not isinstance(graph, dict):
        return []
    return [str((n.get("inputs") or {}).get("image") or "") for n in graph.values()
            if isinstance(n, dict) and n.get("class_type") == "LoadImage"]


def clean_video(body: dict) -> tuple:
    """(job, error) for a picture-to-video job: each scene is a ready ComfyUI clip graph (built by the studio's own
    media-gen.ts) that starts from one of the job's pictures. Pure + tested."""
    photos, film = body.get("photos"), body.get("film")
    if not isinstance(photos, list) or not 1 <= len(photos) <= VIDEO_SCENES:
        return None, f"send 1 to {VIDEO_SCENES} pictures"
    names, err = _photos(photos, VIDEO_PHOTO)
    if err:
        return None, err
    scenes = (film or {}).get("scenes") if isinstance(film, dict) else None
    if not isinstance(scenes, list) or not 1 <= len(scenes) <= VIDEO_SCENES:
        return None, f"send 1 to {VIDEO_SCENES} scenes"
    for sc in scenes:
        wanted = graph_inputs((sc or {}).get("clip")) if isinstance(sc, dict) else []
        if not wanted or any(w not in names for w in wanted):
            return None, "each scene must start from one of the job's pictures"
        if sc.get("picture") or sc.get("follow"):
            return None, "queued scenes start from their own picture"
    try:
        cut = float(film.get("cut") or 0)
    except (TypeError, ValueError):
        cut = 0
    if not 1 <= cut <= 30:
        return None, "the cut length must be 1 to 30 seconds"
    source = str(body.get("source") or "")
    return {"kind": "video", "title": str(body.get("title") or "Video")[:120], "session": None,
            "source": source if SOURCE.fullmatch(source) else None,
            "photos": [{"name": p["name"], "png": p["png"]} for p in photos],
            "film": {"cut": cut, "pace": str(film.get("pace") or "")[:60],
                     "scenes": [{"id": i, "clip": sc["clip"]} for i, sc in enumerate(scenes, 1)]}}, ""


def clean_image(body: dict) -> tuple:
    """(job, error) for a queued picture: a ComfyUI graph the studio built, with the photos it reads, if any. Only plain
    nodes, and only pictures the job brings itself. Pure + tested."""
    photos, graph = body.get("photos") or [], body.get("graph")
    if not isinstance(photos, list) or len(photos) > 6:
        return None, "send up to 6 photos"
    names, err = _photos(photos, IMAGE_PHOTO)
    if err:
        return None, err
    if not isinstance(graph, dict) or not graph:
        return None, "the picture's graph is missing"
    nodes = {}
    for key, n in graph.items():
        kind = n.get("class_type") if isinstance(n, dict) else None
        if not isinstance(kind, str) or not 1 <= len(kind) <= 200 or not isinstance(n.get("inputs"), dict):
            return None, "each step of the graph needs its class_type and inputs"
        nodes[str(key)] = {"class_type": kind, "inputs": n["inputs"]}
    try:
        size = len(json.dumps(nodes).encode())
    except (TypeError, ValueError, RecursionError):
        return None, "the graph couldn't be read"
    if size > GRAPH_MAX:
        return None, f"the graph is over {GRAPH_MAX // 1000} KB"
    if any(w not in names for w in graph_inputs(nodes)):
        return None, "the graph names a picture that wasn't sent"
    return {"kind": "image", "title": str(body.get("title") or "Picture")[:120], "session": str(body.get("session") or "")[:64] or None,
            "photos": [{"name": p["name"], "png": p["png"]} for p in photos], "graph": nodes}, ""


# ── one start of a job ──
def request_of(job: dict) -> str:
    """The id of this start: the GPU machine takes each one once. A job cut off gets a new one. Pure + tested."""
    n = int(job.get("attempt") or 0)
    return f"{job['id']}-r{n}" if n else job["id"]


def follow_of(job: dict) -> str:
    """The id this start has in the job history (og_jobs.py). A new start gets its own entry, because a finished one never
    opens again (Forge #54). Pure + tested."""
    session, n = str(job.get("session") or ""), int(job.get("attempt") or 0)
    if job.get("kind") != "print" or not SESSION.fullmatch(session):
        return "q-" + request_of(job)
    return f"{session[:56]}-r{n}" if n else session


def start_body(job: dict) -> tuple:
    """(path, body) that starts this job on the GPU machine, once its photos are in ComfyUI. Pure + tested."""
    if job["kind"] == "video":
        return "/og/media/film", film_body(job)
    if job["kind"] == "image":
        chat = str(job.get("session") or "")
        return "/og/queue/image", {"id": follow_of(job), "request": request_of(job), "title": job["title"], "graph": job["graph"],
                                   **({"chat": chat} if SESSION.fullmatch(chat) else {})}
    return "/og/print", {"make": job["make"], "request": request_of(job), "title": job.get("title") or "3D print",
                         "session": follow_of(job)}


class NotNow(RuntimeError):
    """The machine can't take the job just now (game mode, its line is full): it waits, and no try is used up."""


def read_answer(job: dict, status: int, answer) -> str:
    """The id of the work a start gave, from the GPU machine's answer; raises when it wasn't taken. Pure + tested."""
    answer = answer if isinstance(answer, dict) else {}
    if job["kind"] == "video" and status in (200, 409):  # 409: this very film had already started
        return "q-" + request_of(job)
    if status == 200 and answer.get("id"):
        return str(answer["id"])
    said = str(answer.get("error") or f"the job wasn't taken ({status})")
    raise (NotNow if status == 503 or status == 409 and "waiting already" in said else RuntimeError)(said)


def film_body(job: dict) -> dict:
    """What the docked machine's film desk gets for a queued video (POST /og/media/film). Its id comes from the queue
    job's, so a hand-over sent again after a lost answer is the same film (409 there), and a new start after a failure is a
    new one. Pure + tested."""
    f = job["film"]
    return {"id": "q-" + request_of(job), "title": job["title"], "chat": "", "cut": f["cut"], "pace": f.get("pace") or "",
            "song": None, "scenes": [{"id": sc["id"], "clip": sc["clip"]} for sc in f["scenes"]]}


def video_ref(issue) -> str:
    """The branch the job sits on: a "Ref: claude/..." line, else forge-inbox. Never main. Pure + tested."""
    m = re.search(r"^\s*Ref:\s*`?(\S+?)`?\s*$", str((issue or {}).get("body") or ""), re.M)
    return m.group(1) if m and INBOX_REFS.fullmatch(m.group(1)) and ".." not in m.group(1) else INBOX_REF


def video_from_issue(issue, owner: str) -> str | None:
    """The job.json path an owner's open `forge-video` issue points at ("Job: inbox/<name>/job.json"), or None.
    Others' issues, pull requests and closed ones are ignored. Pure + tested."""
    if not isinstance(issue, dict) or "pull_request" in issue or issue.get("state") != "open":
        return None
    if str((issue.get("user") or {}).get("login") or "").lower() != owner.lower():
        return None
    if VIDEO_LABEL not in [str(l.get("name")) for l in issue.get("labels") or [] if isinstance(l, dict)]:
        return None
    m = re.search(r"^\s*Job:\s*`?(\S+?)`?\s*$", str(issue.get("body") or ""), re.M)
    return m.group(1) if m and INBOX_PATH.fullmatch(m.group(1)) else None


def video_job(bundle, folder: str, fetch, number: int) -> tuple:
    """(queue body, error) from a job.json on the inbox branch. `fetch(path)` reads a file next to it, as bytes.
    job.json: {"title", "film": {cut, pace, scenes}, "pictures": [names]}; each picture sits in the same folder."""
    if not isinstance(bundle, dict) or not isinstance(bundle.get("pictures"), list):
        return None, "job.json needs its pictures"
    photos = []
    for name in bundle["pictures"][:VIDEO_SCENES + 1]:
        if not VIDEO_PHOTO.fullmatch(str(name)):
            return None, "a picture has an unexpected name"
        try:
            data = fetch(f"{folder}/{name}")
        except Exception as e:  # noqa: BLE001
            return None, f"{name} couldn't be read ({type(e).__name__})"
        photos.append({"name": name, "png": base64.b64encode(data).decode()})
    body = {"kind": "video", "title": bundle.get("title"), "photos": photos, "film": bundle.get("film"), "source": f"gh-{int(number)}"}
    job, err = clean_job(body)
    return (body, "") if job else (None, err)


def public(job: dict, position: int | None = None) -> dict:
    """What the studio sees of a job: never the photos. Pure + tested."""
    out = {k: job.get(k) for k in ("id", "kind", "title", "state", "note", "created", "sent_at", "sent_to", "print_id", "error", "source")}
    out.update(attempt=int(job.get("attempt") or 0), machine=job.get("machine") or job.get("sent_to"))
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


def over(job: dict) -> bool:
    """Nothing more will happen to it. A job an older kit handed over counts: nobody noted how it was followed."""
    return job.get("state") in ("done", "failed", "cancelled") or bool(job.get("legacy") and job.get("state") == "sent")


def version(job: dict) -> tuple:
    """Which of two copies of a job is newer: `rev`, then `updated`; `by` only so both PCs pick the same one."""
    return int(job.get("rev") or 0), float(job.get("updated") or 0), str(job.get("by") or "")


def _number(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v < 1e12


def _heads_up(raw: dict) -> dict:
    """A job file from any kit, with what newer ones added (kit 1.9.58 and before had no rev, attempt or machine)."""
    if "rev" not in raw:
        raw = {**raw, "rev": 0, "updated": float(raw.get("created") or 0), "attempt": 0, "machine": raw.get("sent_to"),
               "pics": len(raw.get("photos") or []), **({"legacy": True} if raw.get("state") == "sent" else {})}
    return raw


class JobQueue:
    """This PC's copy of the shared job list. Only the leader calls `tick`; everything else is for either PC."""

    def __init__(self, folder: str, log=print, me: str = "intel"):
        self.dir = os.path.join(folder, "queue")
        os.makedirs(self.dir, exist_ok=True)
        self.log, self.me = log, me
        self.lock = threading.RLock()
        self.sent: dict[str, dict] = {}    # peer -> {job id: the version it has}
        self.heavy: set[str] = set()       # jobs whose photos the other PC needs: new here, or asked for
        self.asked: dict[str, float] = {}  # photos asked for, and when
        self.flying = ""                   # the job being handed over right now
        try:
            with open(os.path.join(self.dir, "gone.json"), encoding="utf-8") as f:
                self.gone: dict[str, int] = {str(k): int(v) for k, v in json.load(f).items()}
        except (OSError, ValueError, TypeError, AttributeError):
            self.gone = {}
        with self.lock:
            for j in self._all(full=True):  # an older kit's file: its photos move next to it
                if j.get("photos") and not self._has(j):
                    self._save(j)
            for j in self._all():  # a hand-over cut off by a restart is sent again, as the same request
                if j.get("state") == "sending":
                    self._bump(j, state="waiting", note=WAITS)
            for name in os.listdir(self.dir):
                if name.endswith(".photos") and not os.path.exists(os.path.join(self.dir, name[:-7] + ".json")):
                    self._delete(os.path.join(self.dir, name))

    # ── storage ──
    def _path(self, jid: str, end: str = ".json") -> str:
        return os.path.join(self.dir, jid + end)

    def _write(self, path: str, what) -> None:
        with open(path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(what, f)
        os.replace(path + ".tmp", path)

    def _delete(self, path: str) -> None:
        try:
            os.remove(path)
        except OSError:
            pass

    def _has(self, job: dict) -> bool:
        """Are its photos on this PC?"""
        return os.path.exists(self._path(job["id"], ".photos"))

    def _ready(self, job: dict) -> bool:
        """Everything a start needs is here. Only a picture can do without photos."""
        return self._has(job) or (job.get("kind") == "image" and not job.get("pics"))

    def _save(self, job: dict) -> None:
        """Photos (they never change) before the job, and off again after it, so a crash between the two loses nothing."""
        photos = job.get("photos")
        if photos and not self._has(job):
            self._write(self._path(job["id"], ".photos"), photos)
        self._write(self._path(job["id"]), {**{k: v for k, v in job.items() if k != "photos"},
                                           "pics": int(job.get("pics") or len(photos or []))})
        if photos == []:
            self._delete(self._path(job["id"], ".photos"))
        if self.gone.pop(job["id"], None) is not None:
            self._write(self._path("gone"), self.gone)

    def _bump(self, job: dict, **new) -> dict:
        """A change made on this PC: the next `rev`."""
        job.update(new, rev=int(job.get("rev") or 0) + 1, updated=max(time.time(), float(job.get("updated") or 0) + 1e-3), by=self.me)
        self._save(job)
        return job

    def _load(self, jid: str, full: bool = True) -> dict | None:
        """One job; `full` with its photos."""
        if not JOB_ID.fullmatch(jid or ""):
            return None
        try:
            with open(self._path(jid), encoding="utf-8") as f:
                job = _heads_up(json.load(f))
        except (OSError, ValueError, TypeError, AttributeError):
            return None
        inline = job.pop("photos", None)
        if full:
            try:
                with open(self._path(jid, ".photos"), encoding="utf-8") as f:
                    job["photos"] = json.load(f)
            except (OSError, ValueError):
                job["photos"] = inline or []
        return job

    def _all(self, full: bool = False) -> list:
        jobs = [self._load(name[:-5], full) for name in sorted(os.listdir(self.dir)) if name.endswith(".json")]
        return sorted((j for j in jobs if j), key=lambda j: float(j.get("created") or 0))  # oldest first

    def _waiting(self) -> list:
        """The line: jobs that were cut off, then oldest first."""
        return sorted((j for j in self._all() if j.get("state") in ("waiting", "sending")), key=lambda j: not j.get("first"))

    def _forget(self, jid: str, rev: int) -> None:
        """Off this PC, and remembered so the other one's copy doesn't bring it back."""
        self.gone[jid] = max(rev, self.gone.pop(jid, 0))
        self.gone = dict(list(self.gone.items())[-GONE_KEPT:])
        self._write(self._path("gone"), self.gone)
        self._delete(self._path(jid))
        self._delete(self._path(jid, ".photos"))

    def _tidy(self) -> None:
        """Keep the latest finished jobs only."""
        for j in sorted((j for j in self._all() if over(j)), key=lambda j: j["updated"])[:-KEEP_DONE]:
            self._forget(j["id"], int(j["rev"]))

    def _room(self, need: int = 0) -> bool:
        """Is there room for `need` more bytes of photos? Failed jobs give theirs up first, oldest first; nothing else does."""
        size = {n: os.path.getsize(os.path.join(self.dir, n)) for n in os.listdir(self.dir) if n.endswith(".photos")}
        left = DISK_MAX - need - sum(size.values())
        for j in self._all() if left < 0 else []:
            if left < 0 and over(j) and j["id"] + ".photos" in size:
                self._delete(self._path(j["id"], ".photos"))
                left += size[j["id"] + ".photos"]
        return left >= 0

    # ── what the studio calls ──
    def add(self, body) -> tuple:
        job, err = clean_job(body)
        if not job:
            return 400, {"error": err}
        size = sum(len(p["png"]) for p in job["photos"])
        if size > JOB_MAX:
            return 413, {"error": f"These photos are over {JOB_MAX * 3 // 4_000_000} MB together. Send fewer or smaller ones."}
        with self.lock:
            waiting = self._waiting()
            if len(waiting) >= QUEUE_MAX:
                return 429, {"error": f"{QUEUE_MAX} jobs are already waiting. Cancel one or wait for the RTX 5080."}
            if not self._room(size):
                return 507, {"error": "The waiting jobs' photos already fill the space kept for them. Cancel one or wait for the RTX 5080."}
            jid = time.strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:6]
            last = max((float(j.get("created") or 0) for j in waiting), default=0.0)
            job.update(id=jid, state="waiting", note=WAITS, created=max(time.time(), last + 1e-6), tries=0,
                       attempt=0, cuts=0, machine=None, pics=len(job["photos"]))
            try:
                self._bump(job)
            except OSError:
                self._delete(self._path(jid, ".photos"))
                return 507, {"error": "The job couldn't be saved: that PC's disk may be full."}
            self.heavy.add(jid)
        self.log(f"Job inbox: {job['title']} is waiting for the RTX 5080 ({len(waiting) + 1} in line)")
        return 200, public(job, len(waiting) + 1)

    def has_source(self, source: str) -> bool:
        """Is a job from this GitHub issue already here (any state)? Stops the same issue being queued twice."""
        with self.lock:
            return any(j.get("source") == source for j in self._all())

    def list(self) -> list:
        with self.lock:
            jobs, line = self._all(), [j["id"] for j in self._waiting()]
            for j in jobs:
                if j.get("state") == "waiting" and not self._ready(j):
                    j["note"] = "Waiting for its photos from the other PC"
        return [public(j, line.index(j["id"]) + 1 if j["id"] in line else None) for j in reversed(jobs)][:60]

    def running(self) -> list:
        """Handed over and not finished, each with its `request` and `follow` (its id in the job history)."""
        with self.lock:
            return [{**j, "request": request_of(j), "follow": follow_of(j)} for j in self._all() if j.get("state") == "sent" and not over(j)]

    def cancel(self, jid: str) -> tuple:
        with self.lock:
            job = self._load(jid, False)
            if not job:
                return 404, {"error": "not found"}
            if job.get("state") != "waiting":
                return 409, {"error": "It's already been handed to the RTX 5080: stop it from Jobs instead."}
            self._bump(job, state="cancelled", note="Cancelled", photos=[])
        return 200, public(job)

    def retry(self, jid: str) -> tuple:
        """A failed job goes back in line, last, with its photos (Forge #46). One that never got there keeps its request
        (its answer may have been lost); one that ran and failed is a new start."""
        with self.lock:
            job = self._load(jid, False)
            if not job:
                return 404, {"error": "not found"}
            if job.get("state") != "failed":
                return 409, {"error": "Only a job that failed can be tried again."}
            if not self._ready(job):
                return 409, {"error": "This job's photos are gone. Make it again from where you started it."}
            last = max((float(j.get("created") or 0) for j in self._waiting()), default=0.0)
            self._bump(job, state="waiting", note=WAITS, tries=0, cuts=0, error=None, first=False, ran=False, machine=None,
                       attempt=int(job.get("attempt") or 0) + bool(job.get("ran")), created=max(time.time(), last + 1e-6))
            position = len(self._waiting())
        self.log(f"Job inbox: {job['title']} is waiting again ({position} in line)")
        return 200, public(job, position)

    # ── the hand-over, called every few seconds by the leader's drive server ──
    def tick(self, gpu, send, known=None) -> str:
        """`gpu()` -> where to send, this PC included (None while the RTX 5080 isn't ready); `send(job, where)` -> the id of
        the work there; `known(job)` -> (outcome, error) when the job history already has this start's end: then its answer
        was lost and it isn't sent again. Hands over the first job in line. Returns what happened, for the log and tests."""
        with self.lock:
            if self.flying:
                return "busy"
            for j in self._waiting():  # its end couldn't be written down (a full disk): the same request again
                if j["state"] == "sending":
                    self._bump(j, state="waiting", note=WAITS)
            job = next((j for j in self._waiting() if self._ready(j)), None)
        if not job:
            return "empty"
        ended = known(job) if known else ("", "")
        if ended[0]:
            with self.lock:
                now = self._load(job["id"], False)
                if not now or now.get("state") != "waiting" or request_of(now) != request_of(job):
                    return "changed"
                self._bump(now, state="sent", sent_at=time.time(), first=False)
                self.settle(job["id"], *ended, request=request_of(job))
            return "settled"
        where = gpu()
        if not where:
            return "no_gpu"
        with self.lock:
            now = self._load(job["id"])
            if not now or now.get("state") != "waiting" or request_of(now) != request_of(job):
                return "changed"
            job = self._bump(now, state="sending", note="Sending it to the RTX 5080")
            self.flying = job["id"]
        try:
            return self._hand_over(job, where, gpu, send)
        finally:
            self.flying = ""

    def _hand_over(self, job: dict, where: str, gpu, send) -> str:
        try:
            pid = send(job, where)
        except Exception as e:  # noqa: BLE001
            return self._not_sent(job, e, isinstance(e, NotNow) or not gpu())
        with self.lock:
            now = self._load(job["id"], False) or {k: v for k, v in job.items() if k != "photos"}
            if request_of(now) != request_of(job) or now.get("state") in ("sent", "done"):
                return "changed"  # the other PC led for a moment and is further on: the same start, so nothing ran twice
            late = now.get("state") == "cancelled"
            self._bump({**now, "rev": max(now["rev"], job["rev"])}, state="sent", sent_to=str(where), machine=str(where), first=False,
                       sent_at=time.time(), print_id=str(pid), error=None, late_cancel=late,
                       note="It had already started when it was cancelled: stop it from Jobs." if late else f"Running on the {where}")
        self.log(f"Job inbox: {job['title']} handed to the {where}")
        return "sent"

    def _not_sent(self, job: dict, e: Exception, away: bool) -> str:
        """The hand-over failed. `away`: the machine or its card left, or it can't take work now; only other failures count."""
        with self.lock:
            now = self._load(job["id"], False)
            if not now or now.get("state") != "sending" or request_of(now) != request_of(job):
                return "changed"
            tries = int(now.get("tries") or 0) + (not away)
            failed = tries >= TRIES_MAX
            # The photos stay with a failed job (Forge #46), so Retry can send it again; _tidy and _room drop old ones.
            self._bump(now, tries=tries, state="failed" if failed else "waiting", note="Couldn't hand it over" if failed else WAITS,
                       error=str(e)[:300] if failed else None)
        self.log(f"Job inbox: handing over {job['title']} failed ({e})" + ("; gave up" if failed else "; will try again"))
        return "failed" if failed else "not_now" if away else "retry"

    def settle(self, jid: str, outcome: str, error: str = "", request: str | None = None) -> bool:
        """How a handed-over job ended: "done", "failed" or "cut_off" (og_jobs.outcome). `request`: which start that was, so a
        late word about an earlier one can't touch the one that's running. True when it changed something."""
        with self.lock:
            job = self._load(jid, False)
            if not job or outcome not in ("done", "failed", "cut_off"):
                return False
            state, same = job.get("state"), request in (None, request_of(job))
            if state == "sent":
                if not same:
                    return False
            elif not (outcome == "done" and (state == "failed" and same or  # it had finished after all
                                             state == "waiting" and job.get("attempt") and request != request_of(job))):
                return False
            cuts = int(job.get("cuts") or 0) + (outcome == "cut_off")
            if outcome == "done":
                self._bump(job, state="done", note="Done", error=None, first=False, photos=[])
            elif job.get("late_cancel"):
                self._bump(job, state="cancelled", note="Cancelled", photos=[])
            elif outcome == "cut_off" and cuts <= CUTS_MAX and (job.get("pics") or job.get("kind") == "image"):
                self._bump(job, state="waiting", note="Cut off: it starts again once the RTX 5080 is docked", first=True, cuts=cuts, tries=0,
                           attempt=int(job.get("attempt") or 0) + 1, machine=None, sent_to=None, sent_at=None, print_id=None, error=None)
            else:
                why = f"The RTX 5080 went away {cuts} times while it was being made." if cuts > CUTS_MAX else "It was cut off, and its photos are gone."
                self._bump(job, state="failed", note="It didn't finish", ran=True, cuts=cuts,
                           error=(why if outcome == "cut_off" else error or "It failed on the RTX 5080.")[:300])
            self._tidy()
        self.log(f"Job inbox: {job['title']}: {job['note']}")
        return True

    # ── the other PC's copy ──
    def news(self, peer: str) -> list:
        """What the other PC hasn't got in this version. Photos go along when the job is new here or it asked for them
        (`pics` says how many there are); also asks for photos this PC lacks, and names the jobs that were tidied away."""
        with self.lock:
            sent, out, size = self.sent.setdefault(peer, {}), [], 0
            for j in self._all():
                if j["state"] == "sending":
                    continue  # a moment later it's one or the other
                if not over(j) and not self._ready(j) and time.time() - self.asked.get(j["id"], 0) > ASK_AGAIN_S:
                    out.append({"id": j["id"], "rev": j["rev"], "want": True})
                heavy = j["id"] in self.heavy and not over(j) and self._has(j)
                if sent.get(j["id"]) == version(j) and not heavy:
                    continue
                if heavy:
                    n = os.path.getsize(self._path(j["id"], ".photos"))
                    if size and size + n > JOB_MAX:
                        continue  # in the next message
                    size += n
                out.append(self._load(j["id"]) if heavy else j)
            return out + [{"id": i, "rev": r, "gone": True} for i, r in self.gone.items() if sent.get(i) != ("gone", r)]

    def told(self, peer: str, items: list) -> None:
        """The other PC has these `news` now."""
        with self.lock:
            sent = self.sent.setdefault(peer, {})
            for j in items:
                if j.get("want"):
                    self.asked[j["id"]] = time.time()
                    continue
                sent[j["id"]] = ("gone", j["rev"]) if j.get("gone") else version(j)
                if j.get("photos") or over(j):
                    self.heavy.discard(j["id"])

    def copy(self, items, peer: str | None = None) -> int:
        """Take the other PC's news. A newer version of a job replaces this PC's, which keeps the photos it has. `peer` saves
        telling it the same again. Returns how many jobs changed here."""
        n = 0
        for it in items if isinstance(items, list) else []:
            if not isinstance(it, dict) or not JOB_ID.fullmatch(str(it.get("id") or "")) or not _number(it.get("rev")):
                continue
            with self.lock:
                mine = self._load(it["id"], False)
                if it.get("want"):
                    if mine and not over(mine) and self._has(mine):
                        self.heavy.add(it["id"])
                elif it.get("gone"):
                    if mine and mine["state"] != "sending" and (over(mine) or mine["rev"] <= it["rev"]):
                        self._forget(it["id"], int(it["rev"]))
                        n += 1
                else:
                    n += self._take(it, mine, peer)
        if n:
            with self.lock:
                self._tidy()
                self._room()
        return n

    def _take(self, it: dict, mine: dict | None, peer: str | None) -> bool:
        part = {"print": "make", "video": "film", "image": "graph"}.get(str(it.get("kind")))
        if not part or not isinstance(it.get(part), dict) or it.get("state") not in STATES \
                or not all(_number(it.get(k) or 0) for k in ("created", "updated", "attempt", "cuts", "tries", "pics")):
            return False
        photos = it.get("photos") if isinstance(it.get("photos"), list) else []
        if _photos(photos, {"print": PHOTO_NAME, "video": VIDEO_PHOTO, "image": IMAGE_PHOTO}[it["kind"]])[1]:
            photos = []  # damaged on the way: asked for again
        job = _heads_up({k: v for k, v in it.items() if k != "photos"} | {"title": str(it.get("title") or "Job")[:120]})
        if job["state"] == "sending":
            job["state"] = "waiting"
        if job["rev"] <= self.gone.get(job["id"], -1) or (job["id"] in self.gone and over(job)):
            return False
        if mine and version(mine) >= version(job):
            if photos and not over(mine) and not self._has(mine):  # the photos it asked for
                self._save({**mine, "photos": photos})
                return True
            return False
        if job["state"] in ("done", "cancelled") or job.get("legacy"):
            job["photos"] = []
        elif photos:
            job["photos"] = photos
        self._save(job)
        if peer:
            self.sent.setdefault(peer, {})[job["id"]] = version(job)
        return True
