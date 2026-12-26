"""OG BOT private job inbox (kit 1.9.51; the owner, 2026-12-25: "Make this possible so I can communicate with you to send
stuff to forge").

A cloud Claude puts a job in the Forge's own database (docs/sql/2026-12-25-forge-inbox.sql, `bun scripts/forge-send.ts`).
The docked machine asks for one every 30 s with its pairing key, makes it with the same print and film desks the studio
uses, shows it in Jobs, and writes back how it went (numbers and one small picture). Only three kinds of job exist (print,
video, and since kit 1.9.53 pictures by the photo editor), each checked by og_queue.clean_private first; nothing in a job can run a command. The Forge's OFF switch (game mode) stops it.
"""
from __future__ import annotations

import base64
import json
import os
import subprocess
import time

ASK_S = 30
PRINT_KEEP = ("ok", "unlike", "status", "size_mm", "volume_cm3", "thin_share", "thinnest_mm", "thickened", "joined", "loose_parts", "repaired",
              "rebuilt", "supports", "match", "faces_in", "seconds", "reasons", "notes")


def pick_plan(body: dict, can_draw: bool) -> tuple:
    """(plan, note): `make` works from the photos alone; `drawn` has the unseen sides drawn first, which needs the photo
    editor's models. Pure + tested."""
    if not isinstance(body.get("drawn"), dict):
        return body["make"], ""
    if can_draw:
        return body["drawn"], ""
    return body["make"], "Made from the photo alone: the photo editor's models aren't on this computer."


class Inbox:
    """`gate()` says "go" or what it waits for; `call(name, args)` asks the database; `clean` is og_queue.clean_private."""

    def __init__(self, here: str, desk, films, book, clean, film_body, call, gate, ready, stopped, log=print, nap=time.sleep):
        self.here, self.desk, self.films, self.book, self.clean, self.film_body = here, desk, films, book, clean, film_body
        self.call, self.gate, self.ready, self.stopped, self.log, self.nap = call, gate, ready, stopped, log, nap
        self.told, self.cancelled, self.pressed_stop = 0.0, False, lambda: False

    def tell(self, jid: str, state: str, note: str = "", result: dict | None = None) -> None:
        """Results are tried for ten minutes; a progress note may get lost."""
        for go in range(20 if state != "working" else 1):
            try:
                said = self.call("report_forge_job", {"p_id": jid, "p_state": state, "p_note": note, "p_result": result})
                self.cancelled = said == "cancelled"
                self.told = time.time()
                return
            except Exception as e:  # noqa: BLE001
                self.log(f"Private inbox: couldn't report ({type(e).__name__})")
                if state != "working":
                    self.nap(30)

    def halted(self) -> bool:
        return self.cancelled or self.pressed_stop() or bool(self.stopped())

    def follow(self, jid: str, look) -> dict:
        """Wait for a desk's job, passing its step on every 30 s."""
        while True:
            d = look() or {}
            if d.get("state") != "running":
                return d
            if time.time() - self.told >= ASK_S:
                self.tell(jid, "working", str(d.get("step") or "Working"))
            self.nap(3)

    def step(self) -> bool:
        """Take one job and see it through. True when there was one."""
        if self.gate() != "go":
            return False
        desk = self.desk()
        if desk is None or desk.busy():
            return False
        got = self.call("claim_forge_job", {})
        if not isinstance(got, dict) or not got.get("id"):
            return False
        jid, self.told, self.cancelled, self.pressed_stop = str(got["id"]), time.time(), False, lambda: False
        body = got.get("body") if isinstance(got.get("body"), dict) else {}
        job, err = self.clean({**body, "kind": got.get("kind"), "title": got.get("title")})
        if not job:
            self.tell(jid, "failed", f"Refused: {err}")
            return True
        self.log(f"Private inbox: making \"{job['title']}\"")
        try:
            for p in job["photos"]:
                with open(os.path.join(desk.comfy, "input", p["name"]), "wb") as f:
                    f.write(base64.b64decode(p["png"]))
            self.ready()
            {"video": self.video, "picture": self.pictures}.get(job["kind"], self.print)(jid, job, body, desk)
        except Exception as e:  # noqa: BLE001
            self.tell(jid, "failed", str(e)[:200])
        return True

    def ended(self, jid: str) -> None:
        """Stopped part-way: a cancelled job is over; the Forge turned off means later, not never."""
        if self.pressed_stop():
            return self.tell(jid, "failed", "Stopped by the owner in Jobs.")
        if not self.cancelled:
            self.tell(jid, "waiting", "Stopped: the Forge was turned off. It starts again when it's on.")

    def print(self, jid: str, job: dict, body: dict, desk) -> None:
        make, note = pick_plan({**body, "make": job["make"]}, bool(desk.status().get("edit")))
        book, sid = self.book(), "cloud-" + jid
        self.pressed_stop = lambda: bool(book and book.stopped({"id": sid}))
        code, got = desk.start({"make": make, "request": jid}, self.halted)
        if code in (409, 503):
            return self.tell(jid, "waiting", str(got.get("error") or "Busy"))
        if code != 200:
            return self.tell(jid, "failed", str(got.get("error") or f"answer {code}"))
        pid = got["id"]
        if book:
            book.update({"id": sid, "kind": "print", "title": job["title"], "state": "running", "meta": {"height_mm": make.get("height_mm"), "printer": make.get("printer")}})
            book.checking(sid, pid, "print")
        d = self.follow(jid, lambda: desk.job(pid))
        rep = d.get("report") or {}
        if rep.get("status") == "stopped" or self.cancelled:
            self.ended(jid)
            if book and self.cancelled:
                book.stop(sid)
            return None
        ok = bool(rep.get("ok"))
        if book:
            book.update({"id": sid, "state": "done" if ok else "failed", "print": pid, "error": " ".join(str(x) for x in rep.get("reasons") or [])[:300]})
        result = {**{k: rep[k] for k in PRINT_KEEP if k in rep}, "print": pid, **({"plan": note} if note else {})}
        pic = self.picture(desk, pid)
        views = [os.path.join(desk.out, pid, f"view-{v}.png") for v in ("front", "back", "left", "right")]
        views = self.small(desk, [v for v in views if os.path.isfile(v)], 18_000)  # what the shape was built from
        self.tell(jid, "done" if ok else "failed", ("Made, but it doesn't look much like the photo" if rep.get("unlike") else "Ready to print") if ok else " ".join(str(x) for x in rep.get("reasons") or ["It didn't pass the print check"]),
                  {**result, **({"picture": pic} if pic else {}), **({"views": views} if views else {})})

    def pictures(self, jid: str, job: dict, body: dict, desk) -> None:
        def stopped(step: str) -> bool:
            if time.time() - self.told >= ASK_S:
                self.tell(jid, "working", step)
            return self.halted()
        try:
            made = desk.draw_only(job["draw"], stopped)
        except BlockingIOError as e:
            return self.tell(jid, "waiting", str(e))
        except InterruptedError:
            return self.ended(jid)
        got = self.small(desk, made, 270_000 // len(made))
        self.tell(jid, "done" if got else "failed", "Pictures made" if got else "The pictures couldn't be read back", {"pictures": got})

    def small(self, desk, files: list, limit: int) -> list:
        """The files as small JPEGs (base64), to send back. [] when that fails: the job itself still counts."""
        try:
            r = files and subprocess.run([desk.python, "-s", os.path.join(self.here, "og_printtest.py"), "--small", str(limit), *files],
                                         capture_output=True, timeout=120, creationflags=0x08000000 if os.name == "nt" else 0)
            return json.loads(r.stdout) if r and r.returncode == 0 else []
        except (OSError, ValueError, subprocess.SubprocessError):
            return []

    def picture(self, desk, pid: str) -> str:
        stl = os.path.join(desk.out, pid, "model.stl")
        if not os.path.isfile(stl):
            return ""
        try:
            r = subprocess.run([desk.python, "-s", os.path.join(self.here, "og_printtest.py"), stl, "400"], capture_output=True,
                               timeout=180, creationflags=0x08000000 if os.name == "nt" else 0)
            return r.stdout.decode("ascii").strip() if r.returncode == 0 and len(r.stdout) < 250_000 else ""
        except (OSError, ValueError, subprocess.SubprocessError):
            return ""

    def video(self, jid: str, job: dict, body: dict, desk) -> None:
        films = self.films()
        if films is None:
            return self.tell(jid, "failed", "Videos aren't set up on this computer.")
        film = self.film_body({**job, "id": jid})
        code, got = films.start_film(film)
        if code not in (200, 409):                             # 409: it had already started before a restart
            return self.tell(jid, "failed", str(got.get("error") or f"answer {code}"))
        d = self.follow(jid, lambda: films.film(film["id"]))
        ok = d.get("state") == "done"
        self.tell(jid, "done" if ok else "failed", "In Jobs on the Pocket" if ok else str(d.get("error") or "The video stopped"),
                  {"film": film["id"], "notes": d.get("notes")})
