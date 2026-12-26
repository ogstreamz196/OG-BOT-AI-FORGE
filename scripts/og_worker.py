"""
OG BOT small jobs on the Intel (the owner, 2026-12-26: "intel becomes a slave worker but continues signal engine").

The PC in charge sends the Intel little text jobs (a title, a sorted list, alt text, a sharper prompt, some JSON) so the
RTX 5080 keeps its memory for the big work. They run one at a time on the Intel's own small models, 4B at most, and only
while the OG SIGNAL ENGINE isn't thinking: the engine always goes first. A job that can't start within 10 minutes says so
instead of hanging. Nothing is written to disk and no prompt is ever logged; answers stay in memory for an hour.

The drive server loads this file and passes in Ollama (`ask`), the signal engine's state (`busy`) and the models.
"""
import json
import re
import threading
import time
import uuid

WAIT_MAX = 20            # jobs waiting at once
WAIT_S = 600             # a job that hasn't started by then gives up
KEEP_S = 3600            # finished answers kept to be collected
KEEP_MAX = 200           # ... and never more than this many
PROMPT_MAX = 12_000      # characters: what a 4B model on this processor reads in reasonable time
SYSTEM_MAX = 4_000
SCHEMA_MAX = 8_000
ANSWER_MAX = 20_000
TOKENS_MAX = 1024
WORK_ID = re.compile(r"[0-9a-f]{12}")
ENGINE_MODEL = "qwen2.5:1.5b"  # the signal engine's own: last choice, so the two don't queue for it
# Best first, for each kind. All 4B or less; nothing outside these lists is ever used.
MODELS = {
    "sort": ["qwen2.5:3b", "llama3.2:3b", "phi4-mini", "qwen3:4b", "gemma3:4b", "qwen2.5-coder:3b"],
    "title": ["llama3.2:3b", "gemma3:4b", "qwen2.5:3b", "phi4-mini", "qwen3:4b", "qwen2.5-coder:3b"],
    "prompt": ["gemma3:4b", "qwen3:4b", "llama3.2:3b", "phi4-mini", "qwen2.5:3b", "qwen2.5-coder:3b"],
    "alt": ["gemma3:4b", "llama3.2:3b", "qwen2.5:3b", "phi4-mini", "qwen3:4b", "qwen2.5-coder:3b"],
    "text": ["qwen3:4b", "gemma3:4b", "phi4-mini", "llama3.2:3b", "qwen2.5:3b", "qwen2.5-coder:3b"],
    "json": ["qwen2.5-coder:3b", "qwen2.5:3b", "qwen3:4b", "phi4-mini", "llama3.2:3b", "gemma3:4b"],
}
TOKENS = {"sort": 400, "title": 60, "prompt": 400, "alt": 120, "text": 800, "json": 800}  # when the job doesn't say
JSON_ONLY = "Answer with valid JSON only: no other words, no code fences."


def pick_model(kind: str, installed) -> str | None:
    """The best installed model for this kind, by the name it's installed under. Pure + tested."""
    norm = lambda t: t if ":" in t else f"{t}:latest"  # noqa: E731
    have = {norm(str(i)): str(i) for i in installed or []}
    return next((have[norm(m)] for m in [*MODELS[kind], ENGINE_MODEL] if norm(m) in have), None)


def clean_work(body) -> tuple:
    """(job, error) for a small job. Pure + tested."""
    if not isinstance(body, dict):
        return None, "send a job"
    kind, prompt, system, schema = (body.get(k) for k in ("kind", "prompt", "system", "schema"))
    if not isinstance(kind, str) or kind not in MODELS:
        return None, "kind must be one of " + ", ".join(MODELS)
    if not isinstance(prompt, str) or not prompt.strip():
        return None, "send a prompt"
    if system is not None and not isinstance(system, str):
        return None, "system must be text"
    if len(prompt) > PROMPT_MAX or len(system or "") > SYSTEM_MAX:
        return None, "that's too long for the small models"
    tokens = body.get("max_tokens")
    if tokens is None:
        tokens = TOKENS[kind]
    if type(tokens) is not int or tokens < 1:
        return None, "max_tokens must be a whole number above 0"
    if schema is not None:
        try:
            if not isinstance(schema, dict) or len(json.dumps(schema)) > SCHEMA_MAX:
                return None, "schema must be a JSON schema under 8 KB"
        except (TypeError, ValueError, RecursionError):
            return None, "schema couldn't be read"
    return {"kind": kind, "prompt": prompt, "system": (system or "").strip(), "schema": schema,
            "max_tokens": min(tokens, TOKENS_MAX)}, ""


def plain(text) -> str:
    """The answer without the model's thinking, also when it was cut off in the middle of it. Pure + tested."""
    t = re.sub(r"<think>.*?</think>", "", str(text or ""), flags=re.S)
    return t.rpartition("</think>")[2].partition("<think>")[0].strip()[:ANSWER_MAX]


def _no(_):
    raise ValueError("not JSON")


def read_json(text: str) -> tuple:
    """(found, value): the JSON in an answer, with or without fences or words around it. Pure + tested."""
    starts = [i for i in (text.find("{"), text.find("[")) if i >= 0]
    tries = [text]
    if starts:
        tries.append(text[min(starts):max(text.rfind("}"), text.rfind("]")) + 1])
    for t in tries:
        try:
            return True, json.loads(t, parse_constant=_no)
        except (ValueError, RecursionError):
            pass
    return False, None


TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}


def fits(value, schema) -> bool:
    """The everyday parts of a JSON schema: type, enum, required, properties, items. The rest isn't checked. Pure + tested."""
    if not isinstance(schema, dict):
        return True
    kinds = schema.get("type")
    kinds = [kinds] if isinstance(kinds, str) else kinds if isinstance(kinds, list) else []
    number = isinstance(value, (int, float)) and not isinstance(value, bool)
    if kinds and not any(number and (k == "number" or value % 1 == 0) if k in ("number", "integer")
                         else isinstance(value, TYPES.get(k, object)) if isinstance(k, str) else True for k in kinds):
        return False
    if isinstance(schema.get("enum"), list) and value not in schema["enum"]:
        return False
    if isinstance(value, dict):
        need, props = schema.get("required"), schema.get("properties")
        if isinstance(need, list) and any(isinstance(k, str) and k not in value for k in need):
            return False
        return not isinstance(props, dict) or all(fits(value[k], s) for k, s in props.items() if k in value)
    if isinstance(value, list):
        return all(fits(v, schema.get("items")) for v in value)
    return True


def check(text: str, kind: str, schema) -> tuple:
    """(answer, error) from what the model said. Pure + tested."""
    if not text:
        return None, "the small model gave no answer"
    if kind != "json" and schema is None:
        return text, ""
    found, value = read_json(text)
    if not found or (schema is None and not isinstance(value, (dict, list))):
        return None, "the small model didn't answer in JSON"
    if not fits(value, schema):
        return None, "the small model's JSON didn't have the right parts"
    try:
        return json.dumps(value, ensure_ascii=False, allow_nan=False), ""
    except (ValueError, RecursionError):  # a number like 1e999, which JSON can't hold
        return None, "the small model didn't answer in JSON"


def public(job: dict) -> dict:
    """What the sender sees: never the prompt. Pure + tested."""
    return {k: job[k] for k in ("id", "state", "text", "error", "model", "ms") if job.get(k) is not None}


class Worker:
    def __init__(self, ask, busy, models, clock=time.time, log=print):
        self.ask, self.busy, self.models, self.clock, self.log = ask, busy, models, clock, log
        self.lock = threading.Lock()  # held for moments only, never while a model works
        self.turn = threading.Lock()  # one job at a time, even if tick() is called twice
        self.jobs = {}                # id -> job, oldest first
        self.doing = None             # the kind the model is on, also after a cancel, until it stops
        self.day, self.count = "", 0

    # ── helpers, called with the lock held ──
    def _waiting(self) -> list:
        return [j for j in self.jobs.values() if j["state"] == "waiting"]

    def _end(self, job: dict, state: str, **more) -> None:
        job.update(state=state, ended=self.clock(), **more)
        for k in ("prompt", "system", "schema"):
            job.pop(k, None)

    def _tidy(self) -> None:
        now = self.clock()
        for j in self._waiting():
            if now - j["since"] > WAIT_S:
                self._end(j, "failed", error=j.get("held") or "The Intel was busy for 10 minutes, so this small job was dropped.")
        ended = [j for j in self.jobs.values() if "ended" in j]
        for n, j in enumerate(ended):
            if now - j["ended"] > KEEP_S or n < len(ended) - KEEP_MAX:
                del self.jobs[j["id"]]

    def _today(self) -> int:
        day = time.strftime("%Y-%m-%d", time.localtime(self.clock()))
        if day != self.day:
            self.day, self.count = day, 0
        return self.count

    # ── what the studio calls ──
    def add(self, body) -> tuple:
        job, err = clean_work(body)
        if not job:
            return 400, {"error": err}
        with self.lock:
            self._tidy()
            if len(self._waiting()) >= WAIT_MAX:
                return 429, {"error": f"{WAIT_MAX} small jobs are already waiting on the Intel."}
            job.update(id=uuid.uuid4().hex[:12], state="waiting", since=self.clock(), tries=0)
            self.jobs[job["id"]] = job
            return 200, public(job)

    def get(self, wid) -> tuple:
        with self.lock:
            self._tidy()
            job = self.jobs.get(str(wid))
            return (200, public(job)) if job else (404, {"error": "not found"})

    def cancel(self, wid) -> tuple:
        """Waiting or working: cancelled for good. A model already on it finishes, and its answer is thrown away."""
        with self.lock:
            self._tidy()
            job = self.jobs.get(str(wid))
            if not job:
                return 404, {"error": "not found"}
            if job["state"] in ("done", "failed"):
                return 409, {"error": "It has already finished."}
            if job["state"] != "cancelled":
                self._end(job, "cancelled")
            return 200, public(job)

    def view(self) -> dict:
        with self.lock:
            self._tidy()
            return {"waiting": len(self._waiting()), "doing": self.doing, "done_today": self._today()}

    # ── the work, called every second by the drive server; takes as long as the model does ──
    def tick(self) -> str:
        """Does the oldest waiting job. Returns what happened, for tests."""
        if not self.turn.acquire(blocking=False):
            return "working"
        try:
            return self._tick()
        finally:
            self.turn.release()

    def _tick(self) -> str:
        with self.lock:
            self._tidy()
            job = next(iter(self._waiting()), None)
        if not job:
            return "empty"
        try:
            if self.busy():
                return self._hold(job, "busy", None)
        except Exception:  # noqa: BLE001 - can't tell: leave the processor to the signal engine
            return self._hold(job, "busy", None)
        try:
            installed = list(self.models() or [])
        except Exception:  # noqa: BLE001
            installed = []
        if not installed:  # Ollama is starting or updating
            return self._hold(job, "no_models", "The Intel's AI didn't answer for 10 minutes.")
        model = pick_model(job["kind"], installed)
        with self.lock:
            if job["state"] != "waiting":
                return "changed"
            if not model:
                self._end(job, "failed", error="The Intel has none of its small models installed yet.")
                return "failed"
            job.update(state="working", model=model, tries=job["tries"] + 1)
            self.doing = job["kind"]
            kind, schema, tokens = job["kind"], job["schema"], job["max_tokens"]
            system = "\n\n".join(s for s in (job["system"], JSON_ONLY if kind == "json" or schema is not None else "") if s)
            messages = ([{"role": "system", "content": system}] if system else []) + [{"role": "user", "content": job["prompt"]}]
        began, answer, err, broke = self.clock(), None, "", ""
        try:
            answer, err = check(plain(self.ask(model, messages, tokens, schema)), kind, schema)
        except Exception as e:  # noqa: BLE001 - only its type: its words could repeat the prompt
            err = broke = f"the small model stopped ({type(e).__name__})"
        with self.lock:
            self.doing = None
            if job["state"] != "working":
                return "cancelled"
            job["ms"] = job.get("ms", 0) + max(0, round((self.clock() - began) * 1000))
            if not err:
                self._today()
                self.count += 1
                self._end(job, "done", text=answer)
            elif not broke and job["tries"] < 2:
                job.update(state="waiting", since=self.clock())  # still first in line; the signal engine may go before it
                return "retry"
            else:
                self._end(job, "failed", error=err[0].upper() + err[1:] + ".")
            state = job["state"]
        self.log(f"Small job ({kind}) {state} with {model} in {job['ms'] / 1000:.0f} s")
        return state

    def _hold(self, job: dict, what: str, why: str | None) -> str:
        with self.lock:
            job["held"] = why
        return what
