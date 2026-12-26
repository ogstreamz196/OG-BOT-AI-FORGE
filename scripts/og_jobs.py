"""
OG BOT job history (kit 1.9.18): every render, 3D model and build, seen from any signed-in device.

The drive server loads this file. Each computer keeps its own book (logs/jobs.json), follows its renders to the
end by itself, and sends a copy to the other computer over the home Wi-Fi.
"""
import hashlib
import json
import os
import re
import shutil
import threading
import time

JOBS_MAX = 200
VIEW_MAX = 120
JOB_SILENT_S = 180   # a job the studio leads (3D, builds) counts as left alone after this long without a word
RUN_LOST_S = 90      # a render that's in neither ComfyUI's queue nor its history
JOB_KINDS = ("image", "song", "video", "print", "build", "other")
JOB_STATES = ("running", "done", "failed", "stopped", "interrupted")
# Over: only a new, separately identified attempt (a new print-desk check) opens a finished or failed job again, and
# nothing opens a stopped one. "interrupted" is not over: the studio or the computer can still pick it back up (Forge #54).
JOB_OVER = ("done", "failed", "stopped")
JOB_SID = re.compile(r"[A-Za-z0-9-]{6,64}")
PRINT_ID = re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}")


def run_outcome(entry: dict | None, kind: str, error_text=lambda d: str(d.get("exception_message") or "ComfyUI reported an error")) -> tuple[str, list[dict], str]:
    """(state, files, error) of one ComfyUI history entry; state "" while there's nothing yet. Pure + tested."""
    if not isinstance(entry, dict):
        return "", [], ""
    st = entry.get("status") or {}
    said = {m[0]: m[1] for m in st.get("messages") or [] if isinstance(m, (list, tuple)) and len(m) == 2}
    if "execution_interrupted" in said:
        return "stopped", [], ""
    if st.get("status_str") == "error":
        return "failed", [], error_text(said.get("execution_error") or {})
    files = [{k: str(f.get(k) or "") for k in ("filename", "subfolder", "type")}
             for out in (entry.get("outputs") or {}).values() if isinstance(out, dict)
             for group in out.values() if isinstance(group, list)
             for f in group if isinstance(f, dict) and f.get("filename")]
    if kind == "print":
        files = [f for f in files if f["filename"].lower().endswith(".glb")]
    files = [f for f in files if f["type"] == "output"] or files
    return "done", files[:24], ""


class JobBook:
    """The job history of this computer, plus copies of the other one's. It follows renders to their end by itself,
    so closing the studio or changing device loses nothing."""

    def __init__(self, folder: str, me, comfy, desk=lambda: None, clock=time.time, log=print,
                 progress=lambda pid: {}, off=lambda: False, error_text=None):
        self.path, self.files_dir = os.path.join(folder, "jobs.json"), os.path.join(folder, "job-files")
        self.me, self.comfy, self.desk, self.clock = me, comfy, desk, clock
        self.log, self.progress, self.off = log, progress, off
        self.error_text = error_text or (lambda d: str(d.get("exception_message") or "ComfyUI reported an error"))
        self.lock = threading.RLock()
        self.sent: dict[str, dict] = {}
        self.jobs: dict[str, dict] = {}
        self.removed: list[str] = []
        try:
            with open(self.path, encoding="utf-8") as f:
                d = json.load(f)
            self.jobs = {j["id"]: j for j in d["jobs"]}
            self.removed = list(d.get("removed") or [])
        except (OSError, ValueError, KeyError, TypeError):
            pass

    def save(self) -> None:
        with self.lock:
            for j in sorted(self.jobs.values(), key=lambda j: j["created"], reverse=True)[JOBS_MAX:]:
                self._forget(j["id"])
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path + ".tmp", "w", encoding="utf-8") as f:
                json.dump({"jobs": list(self.jobs.values()), "removed": self.removed[-300:]}, f)
            os.replace(self.path + ".tmp", self.path)

    def _forget(self, sid: str) -> None:
        self.jobs.pop(sid, None)
        try:
            os.remove(os.path.join(self.files_dir, sid + ".json"))
        except OSError:
            pass

    def _ms(self) -> int:
        return int(self.clock() * 1000)

    def _job(self, sid: str, kind: str, title: str, led: bool) -> dict:
        """This computer's job with that id, made if it's new. `led`: the studio leads it step by step."""
        j = self.jobs.get(sid)
        if j is None:
            now = self._ms()
            j = self.jobs[sid] = {"id": sid, "kind": kind if kind in JOB_KINDS else "other", "title": title[:300] or "Job",
                                  "machine": self.me(), "state": "running", "step": "Starting", "error": "",
                                  "created": now, "updated": now, "touched": now, "led": led, "total": 1,
                                  "runs": {}, "files": [], "meta": {}, "print": "", "styled": "", "checking": None, "auto": 0}
        return j

    def _to(self, j: dict, state: str, error: str = "") -> None:
        if j["state"] != state or j["error"] != error:
            j["state"], j["error"], j["updated"] = state, error[:300], self._ms()
            if state != "running":
                j["step"] = ""

    def _mine(self, sid) -> dict | None:
        j = self.jobs.get(str(sid))
        return j if j and j["machine"] == self.me() else None

    # what the studio tells us
    def stopped(self, tag) -> bool:
        j = self._mine(tag.get("id")) if isinstance(tag, dict) else None
        return bool(j and j["state"] == "stopped")

    def queued(self, tag, pid: str) -> None:
        """ComfyUI accepted a render. `tag` is what the studio said about it (nothing from older pages)."""
        tag = tag if isinstance(tag, dict) else {}
        sid = str(tag.get("id") or "")
        with self.lock:
            j = self._job(sid if JOB_SID.fullmatch(sid) else "run-" + re.sub(r"[^A-Za-z0-9-]", "", pid)[:50],
                          str(tag.get("kind") or "other"), str(tag.get("title") or "Render"), False)
            if j["machine"] != self.me():
                return
            late = j["state"] in JOB_OVER
            if late:
                # Accepted after the job was over (Forge #46, #54): it stays as it is and the late render is cancelled.
                j["runs"][pid] = {"state": "stopped", "lost": None}
            else:
                j["runs"][pid] = {"state": "running", "lost": None}
                try:
                    j["total"] = max(j["total"], min(500, int(tag.get("total") or 1)))
                except (TypeError, ValueError):
                    pass
                if JOB_SID.fullmatch(str(tag.get("chat") or "")):
                    j["meta"]["chat"] = tag["chat"]
                j["touched"] = self._ms()
                self._to(j, "running")
            self.save()
        if late:
            try:
                self.comfy("/queue", {"delete": [pid]})
            except Exception as e:  # noqa: BLE001
                self.log(f"Job history: ComfyUI didn't take the stop: {e}")

    def update(self, b: dict, project=None) -> dict | None:
        """The studio opens, moves on or closes a job it leads. Returns the job as it stands here."""
        sid = str(b.get("id") or "")
        if not JOB_SID.fullmatch(sid):
            return None
        with self.lock:
            j = self._job(sid, str(b.get("kind") or "other"), str(b.get("title") or ""), True)
            if j["machine"] != self.me():
                return None
            if j["state"] == "stopped":  # stays stopped, but keeps a model that passed before that
                if PRINT_ID.fullmatch(str(b.get("print") or "")) and j["print"] != b["print"]:
                    j["print"] = b["print"]
                    self.save()
                return dict(j)
            # Messages can arrive out of order (Forge #46): a 30 s "still running" sent before "done" must not open it
            # again. Pages since kit 1.9.47 number every message (`seq`); older pages can't reopen a finished job.
            seq = b.get("seq")
            seq = seq if isinstance(seq, int) and not isinstance(seq, bool) and 0 < seq < 2**53 else None
            if seq is not None and seq <= int(j.get("seq") or 0):
                return dict(j)
            if seq is not None:
                j["seq"] = seq
            if j["state"] in JOB_OVER:
                # Over is final (Forge #54): a later message can still name the model that passed, nothing else.
                if PRINT_ID.fullmatch(str(b.get("print") or "")) and j["print"] != b["print"]:
                    j["print"] = b["print"]
                self.save()
                return dict(j)
            before = (j["state"], j["print"], j["error"])
            j["led"], j["touched"] = True, self._ms()
            if isinstance(b.get("meta"), dict):
                said = j["meta"].get("reply") if j["kind"] == "print" else None  # the check's own warning stays
                j["meta"] = {k: v for k, v in b["meta"].items() if k in ("height_mm", "printer", "reply", "project", "chat")
                             and isinstance(v, (str, int, float)) and len(str(v)) <= 2000
                             or k == "thumb" and isinstance(v, str) and len(v) <= 6000 and v.startswith("data:image/jpeg;base64,")}
                if said:
                    j["meta"].setdefault("reply", said)
            if PRINT_ID.fullmatch(str(b.get("print") or "")):
                j["print"] = b["print"]
            state = b.get("state") if b.get("state") in JOB_STATES else "running"
            self._to(j, state, str(b.get("error") or ""))
            if state == "running":
                j["step"] = str(b.get("step") or j["step"])[:120]
            if isinstance(project, dict) and isinstance(project.get("files"), dict):
                os.makedirs(self.files_dir, exist_ok=True)
                with open(os.path.join(self.files_dir, sid + ".json"), "w", encoding="utf-8") as f:
                    json.dump({"name": str(project.get("name") or "project")[:80],
                               "files": {str(k): v for k, v in project["files"].items() if isinstance(v, str)}}, f)
                j["meta"]["project"] = str(project.get("name") or "project")[:80]
            if before != (j["state"], j["print"], j["error"]) or project:
                self.save()
            return dict(j)

    def add_file(self, sid, f: dict) -> None:
        """The finished film of a job made of many clips: first in its files, so it's what opens."""
        with self.lock:
            j = self._mine(sid)
            if j and isinstance(f, dict):
                j["files"] = [f] + [x for x in j["files"] if x != f][:59]
                self.save()

    def received(self, sid, title: str, make=None) -> None:
        """A print the Intel's inbox handed over (Forge #49): open its history entry here if nothing leads it yet.
        Never touches a job that already exists, so a page's own job and a resent hand-over stay as they are."""
        sid = str(sid or "")
        if not JOB_SID.fullmatch(sid):
            return
        with self.lock:
            if sid in self.jobs:
                return
            j = self._job(sid, "print", str(title or "3D print")[:120], False)
            make = make if isinstance(make, dict) else {}
            for k in ("height_mm", "printer"):
                v = make.get(k)
                if isinstance(v, (int, float, str)) and not isinstance(v, bool) and len(str(v)) <= 40:
                    j["meta"][k] = v
            j["step"] = "Sent by the Intel PC"
            self.save()

    def checking(self, sid, jid: str, what: str) -> None:
        """A 3D model went to the print desk for this job (`what`: print or styled)."""
        with self.lock:
            j = self._mine(sid)
            if not j or j["state"] == "stopped":
                return  # nothing opens a stopped job (Forge #54)
            seen = j.setdefault("checks", [])
            if jid in seen:
                return  # the same check again, arriving late: not a new attempt
            if j["state"] in JOB_OVER and what != "styled":
                return  # only a new colours/base check (its own print id) opens a finished job again
            seen.append(jid)
            j["checks"] = seen[-20:]
            j.pop("blocked", None)
            j["checking"], j["touched"] = {"id": jid, "what": what}, self._ms()
            self._to(j, "running")
            self.save()

    def project(self, sid: str) -> dict | None:
        if not JOB_SID.fullmatch(sid):
            return None
        try:
            with open(os.path.join(self.files_dir, sid + ".json"), encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def stop(self, sid: str) -> dict | None:
        with self.lock:
            j = self._mine(sid)
            if not j:
                return None
            pids = [p for p, r in j["runs"].items() if r["state"] == "running"]
            if j["state"] in ("running", "interrupted"):
                j["checking"] = None
                for p in pids:
                    j["runs"][p]["state"] = "stopped"
                self._to(j, "stopped")
                self.save()
        try:
            if pids:
                self.comfy("/queue", {"delete": pids})
                if any(r[1] in pids for r in self.comfy("/queue").get("queue_running") or []):
                    self.comfy("/interrupt", {})  # only when it's this job that's on the card
        except Exception as e:  # noqa: BLE001
            self.log(f"Job history: ComfyUI didn't take the stop: {e}")
        return dict(j)

    def remove(self, ids) -> None:
        """Off the list; the pictures and models themselves stay."""
        with self.lock:
            for sid in [str(i) for i in ids or []][:500]:
                j = self.jobs.get(sid)
                if JOB_SID.fullmatch(sid) and not (j and j["state"] == "running" and j["machine"] == self.me()):
                    self._forget(sid)
                    self.removed.append(sid)
            self.removed = self.removed[-300:]
            self.save()

    # following jobs to their end
    def tick(self) -> bool:
        """One look at everything that's running. True while there is something."""
        with self.lock:
            mine = [j for j in self.jobs.values() if j["machine"] == self.me() and
                    (j["state"] == "running" or j["checking"] or any(r["state"] == "running" for r in j["runs"].values()))]
        changed = False
        for j in mine:
            before = json.dumps([j["state"], j["print"], j["styled"], j["checking"], j["files"]])
            self._follow(j)
            changed |= before != json.dumps([j["state"], j["print"], j["styled"], j["checking"], j["files"]])
        if changed:
            self.save()
        return bool(mine)

    def _follow(self, j: dict) -> None:
        now, queue = self.clock(), None
        for pid, r in list(j["runs"].items()):
            if r["state"] != "running":
                continue
            try:
                state, files, err = run_outcome((self.comfy(f"/history/{pid}") or {}).get(pid), j["kind"], self.error_text)
                queue = queue if queue is not None else self.comfy("/queue")
                on = any(q[1] == pid for q in queue.get("queue_running") or [])
                waits = any(q[1] == pid for q in queue.get("queue_pending") or [])
            except Exception:  # noqa: BLE001 — ComfyUI is busy, restarting or off
                state, files, err, on, waits = "", [], "", False, False
            with self.lock:
                if r["state"] != "running":
                    continue  # stopped meanwhile
                if state:
                    r.update(state=state, error=err)
                    j["files"] = (j["files"] + [f for f in files if f not in j["files"]])[-60:]
                elif on or waits:
                    r["lost"] = None
                    if not j["led"]:
                        p = self.progress(pid)
                        j["step"] = ("Waiting in line" if waits else f"Step {p['value']} of {p['max']}" if p.get("max") else "Working")
                else:
                    r["lost"] = r.get("lost") or now
                    if now - r["lost"] > RUN_LOST_S:
                        r.update(state="failed", error="The image engine stopped before it was finished.")
        with self.lock:
            if j["checking"]:
                self._follow_check(j)
            if j["state"] == "running":
                self._settle(j, now)

    def _follow_check(self, j: dict) -> None:
        c, desk = j["checking"], self.desk()
        d = desk.job(c["id"]) if desk else None
        if d and d.get("state") != "done":
            j["step"] = str(d.get("step") or "Checking")[:120]
            return
        j["checking"] = None
        rep = (d or {}).get("report") or {}
        if rep.get("ok"):
            j[c["what"]] = c["id"]
            if rep.get("unlike"):  # kit 1.9.58: printable, but nothing like the photos
                j["meta"]["reply"] = str(next(iter(rep.get("notes") or []), ""))[:300]
        elif d:
            j["blocked"] = " ".join(str(x) for x in rep.get("reasons") or [])[:300]
        if c["what"] == "styled":  # the model itself was already done
            self._to(j, "done")

    def _settle(self, j: dict, now: float) -> None:
        """Is it over, now that nobody may be watching?"""
        states = [r["state"] for r in j["runs"].values()]
        if "running" in states or j["checking"]:
            return
        if j["kind"] == "print" and j["print"] and not j["led"]:
            self._to(j, "done")  # nobody else will say more: a model that passed is the end (Forge #49)
            return
        silent = now * 1000 - j["touched"] > JOB_SILENT_S * 1000
        if not silent and (j["led"] or len(states) < j["total"]):
            return
        err = next((r.get("error") for r in j["runs"].values() if r["state"] == "failed"), "") or ""
        if j["kind"] == "print":
            if j["print"]:
                self._to(j, "done")
            elif j.get("blocked"):
                self._to(j, "failed", j["blocked"])
            elif j["files"] and j["auto"] < 2 and self._check_alone(j):
                return
            elif err:
                self._to(j, "failed", err)
            else:
                self._to(j, "interrupted", "The studio was closed before the shape was built.")
        elif j["led"]:
            self._to(j, "interrupted", "The studio was closed before it was finished.")
        elif err and "done" not in states:
            self._to(j, "failed", err)
        elif "stopped" in states and "done" not in states:
            self._to(j, "stopped")
        elif len(states) < j["total"]:
            self._to(j, "interrupted", f"{len(states)} of {j['total']} were sent before the studio was closed.")
        else:
            self._to(j, "done", err)

    def _check_alone(self, j: dict) -> bool:
        """The shape is built but whoever asked for it left: check it and make the print files here."""
        desk = self.desk()
        if not desk or self.off():
            return False
        j["auto"] += 1
        f = j["files"][-1]
        code, b = desk.start({"comfy": f, "height_mm": j["meta"].get("height_mm"), "printer": j["meta"].get("printer")})
        if code == 409:  # the desk is busy with another model: next look
            j["auto"] -= 1
            return True
        if code != 200:
            j["blocked"] = str(b.get("error") or "")[:300]
            return False
        j["checking"] = {"id": b["id"], "what": "print"}
        return True

    # the other computer's copy, so the list is there when this one is off
    def news(self, peer: str) -> list[dict]:
        sent = self.sent.setdefault(peer, {})
        with self.lock:
            return [dict(j) for j in self.jobs.values() if j["machine"] == self.me() and sent.get(j["id"]) != (j["updated"], j["print"], j["styled"])][:60]

    def told(self, peer: str, items: list[dict]) -> None:
        self.sent.setdefault(peer, {}).update({j["id"]: (j["updated"], j["print"], j["styled"]) for j in items})

    def copy(self, items) -> int:
        n = 0
        with self.lock:
            for j in items if isinstance(items, list) else []:
                if not isinstance(j, dict) or not JOB_SID.fullmatch(str(j.get("id") or "")) or j["id"] in self.removed:
                    continue
                old = self.jobs.get(j["id"])
                if j.get("machine") not in ("intel", "pocket") or j["machine"] == self.me() or (old and old["machine"] == self.me()):
                    continue
                if not all(isinstance(j.get(k), int) for k in ("created", "updated")) or j.get("state") not in JOB_STATES:
                    continue
                self.jobs[j["id"]] = j
                n += 1
            if n:
                self.save()
        return n

    def view(self) -> dict:
        with self.lock:
            items = [{k: j.get(k) for k in ("id", "kind", "title", "machine", "state", "step", "error", "created", "updated",
                                            "files", "meta", "print", "styled", "total")}
                     | {"finished": sum(r["state"] == "done" for r in (j.get("runs") or {}).values())} for j in self.jobs.values()]
            return {"machine": self.me(), "now": self._ms(), "removed": self.removed[-300:],
                    "items": sorted(items, key=lambda j: j["created"], reverse=True)[:VIEW_MAX]}


CHATS_MAX = 1000
CHAT_FILE_MAX = 64_000_000
CHAT_ROOM = 3_000_000_000   # never fill the computer's disk with chats
SHA = re.compile(r"[0-9a-f]{64}")


def chat_head(h) -> dict | None:
    """A chat's entry as the studio sent it, cleaned; None when it isn't one. Pure + tested."""
    if not isinstance(h, dict) or not JOB_SID.fullmatch(str(h.get("id") or "")) or not re.fullmatch(r"[a-z0-9]{2,20}", str(h.get("tool") or "")):
        return None
    files = h.get("files") if isinstance(h.get("files"), list) else []
    if not all(isinstance(f, str) and SHA.fullmatch(f) for f in [h.get("data"), *files]) or len(files) > 400:
        return None
    try:
        created, updated = int(h["created"]), int(h["updated"])
    except (KeyError, TypeError, ValueError):
        return None
    thumb = h.get("thumb")
    ok = isinstance(thumb, str) and len(thumb) <= 8000 and thumb.startswith("data:image/jpeg;base64,")
    return {"id": h["id"], "tool": h["tool"], "title": str(h.get("title") or "")[:200], "tag": str(h.get("tag") or "")[:80],
            "named": h.get("named") is True, "thumb": thumb if ok else "", "created": created, "updated": updated,
            "data": h["data"], "files": sorted(set(files))}


class ChatShelf:
    """Kit 1.9.22 chat history: the studio's chats with every tool, photos included, kept on this computer so any signed-in
    device can carry on. A chat is one entry in index.json plus files named after their own SHA-256."""

    def __init__(self, folder: str, clock=time.time, free=lambda p: shutil.disk_usage(p).free):
        self.dir, self.clock, self.free = os.path.join(folder, "chats"), clock, free
        self.lock = threading.RLock()
        self.index = os.path.join(self.dir, "index.json")
        self.chats: dict[str, dict] = {}
        self.removed: list[str] = []
        try:
            with open(self.index, encoding="utf-8") as f:
                d = json.load(f)
            self.chats, self.removed = {c["id"]: c for c in d["chats"]}, list(d.get("removed") or [])
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError):
            try:  # damaged: keep it for a look, never write over it
                os.replace(self.index, self.index + f".bad-{int(clock())}")
            except OSError:
                pass

    def _write(self) -> None:
        os.makedirs(self.dir, exist_ok=True)
        with open(self.index + ".tmp", "w", encoding="utf-8") as f:
            json.dump({"chats": list(self.chats.values()), "removed": self.removed[-2000:]}, f)
        os.replace(self.index + ".tmp", self.index)

    def view(self) -> dict:
        with self.lock:
            items = sorted(self.chats.values(), key=lambda c: c["updated"], reverse=True)
            return {"items": [c if i < 150 else {**c, "thumb": ""} for i, c in enumerate(items)], "removed": self.removed[-2000:]}

    def path(self, sid: str, name: str) -> str | None:
        return os.path.join(self.dir, sid, name) if JOB_SID.fullmatch(sid) and SHA.fullmatch(name) else None

    def file(self, sid: str, name: str) -> str | None:
        p = self.path(sid, name)
        return p if p and os.path.isfile(p) else None

    def put(self, sid: str, name: str, stream, length: int) -> tuple[int, dict]:
        """One file of a chat. Kept only when its contents match its name."""
        p = self.path(sid, name)
        if not p or not 0 <= length <= CHAT_FILE_MAX:
            return 400, {"error": "that file can't be kept"}
        os.makedirs(self.dir, exist_ok=True)
        if self.free(self.dir) < CHAT_ROOM + length:
            return 507, {"error": "this computer's disk is almost full"}
        os.makedirs(os.path.dirname(p), exist_ok=True)
        tmp, sha, left = f"{p}.{threading.get_ident()}.part", hashlib.sha256(), length
        try:
            with open(tmp, "wb") as f:
                while left > 0:
                    b = stream.read(min(left, 1 << 16))
                    if not b:
                        break
                    sha.update(b)
                    f.write(b)
                    left -= len(b)
            if left or sha.hexdigest() != name:
                return 400, {"error": "the file didn't arrive whole"}
            os.replace(tmp, p)
            return 200, {"ok": True}
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)

    def save(self, h, was) -> tuple[int, dict]:
        """Keep a chat. `was`: the newest version the sender had seen; a newer one here is never written over."""
        c = chat_head(h)
        if not c:
            return 400, {"error": "that isn't a chat"}
        with self.lock:
            if c["id"] in self.removed:
                return 410, {"error": "deleted"}
            old = self.chats.get(c["id"])
            if old and old["updated"] == c["updated"]:
                return 200, {"ok": True}
            if old and (old["updated"] > c["updated"] or old["updated"] > (was if isinstance(was, int) else 0)):
                return 409, {"error": "changed on another device", "updated": old["updated"]}
            if not old and len(self.chats) >= CHATS_MAX:
                return 507, {"error": f"{CHATS_MAX} chats are kept already: delete some first"}
            want = {c["data"], *c["files"]}
            missing = sorted(n for n in want if not self.file(c["id"], n))
            if missing:
                return 200, {"missing": missing}
            self.chats[c["id"]] = c
            self._write()
            for n in os.listdir(os.path.join(self.dir, c["id"])):
                if n not in want and not n.endswith(".part"):
                    try:
                        os.remove(os.path.join(self.dir, c["id"], n))
                    except OSError:
                        pass  # being read right now: next save
            return 200, {"ok": True}

    def remove(self, ids) -> None:
        with self.lock:
            for sid in [str(i) for i in ids or []][:500]:
                if not JOB_SID.fullmatch(sid):
                    continue
                self.chats.pop(sid, None)
                if sid not in self.removed:
                    self.removed.append(sid)
                shutil.rmtree(os.path.join(self.dir, sid), ignore_errors=True)
            self._write()
