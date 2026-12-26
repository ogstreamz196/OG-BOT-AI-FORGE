"""
Claude and ChatGPT for OFFLINE FORGE, on the plans the owner already pays for (docs/INTERFACE_CONTRACT.md, part D).

The owner, 2026-12-26: "i dont pay anything more then im currenty paying,, dont want any additional cost". So there are no API
keys, credits or pay-per-use services here. Each AI runs through its own official program, signed in with the owner's plan:
Claude Code (`claude -p`, no tools) and OpenAI's Codex (`codex exec`, no commands, read-only, nothing kept, empty folder).

What makes sure nothing is charged:
- every variable that could name a key, another account or another service is removed before a program starts;
- the program itself is asked how it's signed in, and only a plan counts. An API-key sign-in is never used;
- both companies can charge past a plan's limit (Claude "usage credits", ChatGPT credits) and neither program can switch that
  off. So the allowance is read first, without using a model, and nothing is asked when LOW_LEFT % or less is left or when it
  can't be read.
Sign-in files are never opened. Questions and answers are never logged.

The drive server loads this file. Claude's half is shared with og_plan.py, which must be in the same folder.
"""
import glob
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time

WHO = ("claude", "chatgpt")
WHY = ("plan", "second_opinion", "local_failed")
NAME = {"claude": "Claude", "chatgpt": "ChatGPT"}
MAX_CHARS = 60_000   # question, instructions and answer shape together
TIMEOUT_S = 180
LOW_LEFT = 30        # the same mark as the planner's warning
FRESH_S = 300        # a reading this old is taken again before asking
STATUS_S = 600       # how often the status reads it again on its own
RETRY_S = 120        # ... when that computer isn't ready (somebody may just have signed in)
REST_S = {"used_up": 900, "signed_out": 300}  # after such an answer, nobody asks for this long
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
OFF = ("shell_tool", "unified_exec", "view_image", "image_generation", "apps", "plugins", "multi_agent", "hooks", "memories",
       "goals", "tool_suggest", "standalone_web_search", "browser_use", "computer_use", "skill_mcp_dependency_install", "fast_mode")
BY_USE = re.compile(r"usage_based|consumption|automation|unknown", re.I)  # ChatGPT plans billed by what's used
CODEX_USED_UP = re.compile(r"usage limit|out of credits|spend cap|rate limit reached", re.I)
CODEX_SIGNED_OUT = re.compile(r"not logged in|log ?in (is )?required|401 unauthorized|token.{0,40}(expired|revoked|invalid)|sign in again", re.I)


def _plan():
    """og_plan.py from the same folder: how Claude Code is found, checked and run."""
    spec = importlib.util.spec_from_file_location("og_plan", os.path.join(os.path.dirname(os.path.abspath(__file__)), "og_plan.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


og_plan = _plan()

# ---- What may leave the house ----
PRIVATE = re.compile(
    r"\b(?:10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2})\b"
    r"|\b[\w-]+(?:\.[\w-]+)*\.(?:ts\.net|trycloudflare\.com)\b"
    r"|\b(?:sk|pk|rk|sbp|sb_secret|ghp|gho|github_pat|xox[abp]|hf)[-_][A-Za-z0-9_-]{16,}"
    r"|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+")


def scrub(text: str) -> str:
    """The PCs' addresses and anything shaped like a key are taken out of what's sent. Pure + tested."""
    return PRIVATE.sub("[removed]", text)


def build_prompt(prompt: str, system: str = "", schema=None) -> str:
    """One text for either program. Pure + tested."""
    parts = []
    if system.strip():
        parts.append("How to answer:\n" + system.strip())
    if schema is not None:
        parts.append("Answer with ONE JSON value and nothing else. It must fit this JSON Schema:\n" + json.dumps(schema, ensure_ascii=False))
    parts.append("The question:\n" + prompt.strip())
    return scrub("\n\n".join(parts))


def only_json(text: str) -> str | None:
    """The JSON in an answer, without a code fence or words around it; None when there isn't any. Pure + tested."""
    t = re.sub(r"^```\w*\s*|\s*```$", "", text.strip())
    cuts = [t] + [t[t.find(a):t.rfind(b) + 1] for a, b in (("{", "}"), ("[", "]")) if t.find(a) >= 0]
    for cut in cuts:
        try:
            json.loads(cut)
            return cut
        except ValueError:
            continue
    return None


# ---- ChatGPT, through Codex ----
def find_codex(local: str | None = None, appdata: str | None = None, which=shutil.which) -> str | None:
    """Codex's own program on this computer, or None. Never npm's .cmd: a batch file garbles the options."""
    local = local or os.environ.get("LOCALAPPDATA") or os.path.expanduser(r"~\AppData\Local")
    appdata = appdata or os.environ.get("APPDATA") or os.path.expanduser(r"~\AppData\Roaming")
    modules = os.path.join(appdata, "npm", "node_modules")
    inside = os.path.join("@openai", "codex-win32-*", "vendor", "*", "bin", "codex.exe")
    seen = which("codex") or ""
    for exe in [os.path.join(local, "Programs", "OpenAI", "Codex", "bin", "codex.exe"),
                *glob.glob(os.path.join(glob.escape(modules), "@openai", "codex", "node_modules", inside)),
                *glob.glob(os.path.join(glob.escape(modules), inside)), seen]:
        if exe.lower().endswith(".exe") and os.path.isfile(exe):
            return exe
    return None


def codex_args(exe: str) -> list:
    """One answer: no commands, no web, read-only, nothing kept, none of the computer's own Codex settings."""
    args = [exe, "exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--sandbox", "read-only",
            "--color", "never", "--json", "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"', "-c", 'web_search="disabled"']
    for f in OFF:
        args += ["-c", f"features.{f}=false"]
    return args + ["-"]


def read_codex(out: str) -> tuple:
    """(answer, what went wrong) from the lines `codex exec --json` prints. Pure + tested."""
    text, wrong = "", ""
    for line in (out or "").splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if not isinstance(d, dict):
            continue
        item = d.get("item") if isinstance(d.get("item"), dict) else {}
        if d.get("type") == "item.completed" and item.get("type") == "agent_message":
            text = str(item.get("text") or "")
        elif d.get("type") == "turn.failed":
            wrong = str((d.get("error") or {}).get("message") if isinstance(d.get("error"), dict) else d.get("error")) or "failed"
        elif d.get("type") == "error":
            wrong = wrong or str(d.get("message") or "failed")
        elif d.get("type") == "turn.completed":
            wrong = ""  # an error before this one was a retry that worked
    return text.strip(), wrong


def read_limits(account, limits) -> dict:
    """{state: "ok"|"low"|"signed_out"|"by_use"|"unknown", usage, credits} from Codex's own account answers. Pure + tested."""
    if not isinstance(account, dict):
        return {"state": "unknown", "usage": None, "credits": False}
    who = account.get("account") or {}
    if who.get("type") != "chatgpt":
        return {"state": "signed_out", "usage": None, "credits": False}
    if BY_USE.search(str(who.get("planType") or "unknown")):
        return {"state": "by_use", "usage": None, "credits": False}
    limits = limits or {}
    sets = [s for s in [limits.get("rateLimits"), *((limits.get("rateLimitsByLimitId") or {}).values())] if isinstance(s, dict)]
    windows = [w for s in sets for w in (s.get("primary"), s.get("secondary")) if isinstance(w, dict) and isinstance(w.get("usedPercent"), (int, float))]
    credits = any(bool((s.get("credits") or {}).get("hasCredits")) for s in sets)
    if not windows:
        return {"state": "unknown", "usage": None, "credits": credits}
    w = max(windows, key=lambda x: x["usedPercent"])
    left = max(0, min(100, round(100 - float(w["usedPercent"]))))
    stop = any(s.get("rateLimitReachedType") or s.get("spendControlReached") for s in sets)
    mins = w.get("windowDurationMins")
    label = "weekly" if mins == 10080 else f"{round(mins / 60)}-hour" if isinstance(mins, (int, float)) and mins >= 60 else "plan"
    return {"state": "low" if stop or left <= LOW_LEFT else "ok", "usage": {"left": 0 if stop else left, "window": label}, "credits": credits}


def codex_account(exe: str, env: dict, timeout: float = 25) -> tuple:
    """(account, limits) from `codex app-server`, the way OpenAI's own apps read them. No model is used."""
    with tempfile.TemporaryDirectory(prefix="og-cloud-", ignore_cleanup_errors=True) as empty:
        p = subprocess.Popen([exe, "app-server"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
                             encoding="utf-8", errors="replace", cwd=empty, env=env, creationflags=NO_WINDOW)
        stop = threading.Timer(timeout, p.kill)
        stop.start()
        got: dict = {}
        try:
            def send(d):
                p.stdin.write(json.dumps(d) + "\n")
                p.stdin.flush()
            send({"method": "initialize", "id": 0, "params": {"clientInfo": {"name": "offline_forge", "title": "Offline Forge", "version": "1"}}})
            for line in p.stdout:
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(d, dict) or d.get("id") not in (0, 1, 2) or "method" in d:
                    continue
                got[d["id"]] = d.get("result")
                if d["id"] == 0:
                    send({"method": "initialized", "params": {}})
                    send({"method": "account/read", "id": 1, "params": {"refreshToken": False}})
                    send({"method": "account/rateLimits/read", "id": 2})
                if 1 in got and 2 in got:
                    break
        finally:
            stop.cancel()
            p.kill()
            p.wait(10)
            for pipe in (p.stdin, p.stdout):
                try:
                    pipe.close()
                except OSError:
                    pass  # it had already gone
    return got.get(1), got.get(2)


class Cloud:
    def __init__(self, log=print, run=subprocess.run, clock=time.time, claude=None, codex=find_codex, account=codex_account, allowance=None):
        self.log, self.run, self.clock = log, run, clock
        self.claude, self.codex, self.account = claude or og_plan.find_setup, codex, account
        self.allowance = allowance or og_plan.allowance
        self._seen: dict = {}       # who -> (when, what _check said)
        self._rest: dict = {}       # who -> (until, state)
        self._asking = threading.Lock()
        self._checking = {w: threading.Lock() for w in WHO}
        self._refreshing = False

    # -- is it signed in with a plan, and how much of it is left --
    def _check(self, who: str) -> dict:
        try:
            if who == "claude":
                got = self.allowance(self.claude(), self.run)
                return {**got, "credits": bool((got.get("usage") or {}).get("credits"))}
            exe = self.codex()
            if not exe:
                return {"state": "none", "usage": None}
            env = og_plan.clean_env()
            r = self.run([exe, "login", "status"], input="", capture_output=True, text=True, encoding="utf-8", errors="replace", env=env,
                         timeout=30, creationflags=NO_WINDOW)
            said = [x.strip() for x in (str(r.stdout or "") + "\n" + str(r.stderr or "")).splitlines()]  # never logged: it can show part of a key
            if r.returncode != 0 or "Logged in using ChatGPT" not in said:
                return {"state": "api_key" if any(x.startswith("API key") or x.startswith("Logged in") for x in said) else "signed_out", "usage": None}
            return {**read_limits(*self.account(exe, env)), "exe": exe}
        except Exception as e:  # noqa: BLE001 - a check that fails means "don't ask"
            self.log(f"Cloud: {NAME[who]} couldn't be checked ({type(e).__name__})")
            return {"state": "unknown", "usage": None}

    def _look(self, who: str, max_age: float) -> dict:
        with self._checking[who]:
            at, got = self._seen.get(who, (None, None))
            if got is None or self.clock() - at > max_age:
                got = self._check(who)
                self._seen[who] = (self.clock(), got)
            return got

    def _state(self, who: str) -> tuple:
        """(state, what the last check said) without checking again."""
        got = self._seen.get(who, (0, None))[1]
        until, why = self._rest.get(who, (0, ""))
        if self.clock() < until:
            return why, got or {}
        return (got["state"], got) if got else ("checking", {})

    def _note(self, who: str, state: str, got: dict) -> str:
        n, u = NAME[who], got.get("usage") or {}
        if state in ("ok", "low"):
            line = f"{u.get('left')}% of the {u.get('window')} allowance left"
            if state == "low":
                line = f"Only {line}, so your own models carry on"
            if got.get("credits"):
                line += ". This account has usage credits: switch them off at claude.ai, Settings, Usage" if who == "claude" \
                    else ". This account holds ChatGPT credits; the Forge stops before they'd be used"
            return line
        return {"checking": "Checking",
                "none": f"{n} isn't set up on this computer. Run its sign-in file on the desktop once.",
                "signed_out": f"{n} is signed out on this computer. Run its sign-in file on the desktop.",
                "api_key": f"{n} is signed in with a paid key here, so it isn't used. Run its sign-in file to use your plan.",
                "by_use": f"This {n} plan is charged by use, so it isn't used.",
                "used_up": f"The {n} plan is used up for now, so your own models carry on.",
                }.get(state, f"How much of the {n} plan is left couldn't be read, so it isn't asked.")

    def status(self) -> dict:
        """{claude: {ready, low, note}, chatgpt: ...}: what's known, at once. A due check runs in the background."""
        out, due = {}, []
        for who in WHO:
            state, got = self._state(who)
            out[who] = {"ready": state in ("ok", "low", "used_up"), "low": state in ("low", "used_up"), "note": self._note(who, state, got)}
            at, last = self._seen.get(who, (0, None))
            if last is None or self.clock() - at > (STATUS_S if last["state"] in ("ok", "low") else RETRY_S):
                due.append(who)
        if due and not self._refreshing:
            self._refreshing = True

            def go():
                try:
                    for who in due:
                        self._look(who, RETRY_S)
                finally:
                    self._refreshing = False
            threading.Thread(target=go, daemon=True).start()
        return out

    # -- asking --
    def _refuse(self, who: str, state: str, got: dict) -> tuple:
        low = state in ("low", "used_up")
        return (429 if low else 503), {"error": self._note(who, state, got), **({"low": True} if low else {})}

    def _ask_chatgpt(self, exe: str, prompt: str) -> dict:
        try:
            with tempfile.TemporaryDirectory(prefix="og-cloud-", ignore_cleanup_errors=True) as empty:
                r = self.run(codex_args(exe), input=prompt, capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=empty,
                             env=og_plan.clean_env(), timeout=TIMEOUT_S, creationflags=NO_WINDOW)
        except subprocess.TimeoutExpired:
            return {"state": "timeout", "text": ""}
        except OSError:
            return {"state": "no_start", "text": ""}
        text, wrong = read_codex(r.stdout)
        if r.returncode == 0 and text and not wrong:
            return {"state": "ok", "text": text}
        said = wrong or str(r.stderr or "")[-2000:]
        return {"state": "used_up" if CODEX_USED_UP.search(said) else "signed_out" if CODEX_SIGNED_OUT.search(said) else "failed", "text": ""}

    def ask(self, body) -> tuple:
        """{who, prompt, system?, schema?, why} -> (200, {text, who, ms}) or an error the studio can show."""
        b = body if isinstance(body, dict) else {}
        who, prompt, system, schema = b.get("who"), b.get("prompt"), b.get("system") or "", b.get("schema")
        if who not in WHO or b.get("why") not in WHY or not isinstance(prompt, str) or not prompt.strip() or not isinstance(system, str):
            return 400, {"error": "send who (claude or chatgpt), why and a prompt"}
        if schema is not None and not isinstance(schema, dict):
            return 400, {"error": "schema must be a JSON Schema object"}
        text = build_prompt(prompt, system, schema)
        if len(text) > MAX_CHARS:
            return 413, {"error": f"That's too long for {NAME[who]} ({MAX_CHARS // 1000},000 characters at most)."}
        state, got = self._state(who)
        if who in self._rest and self.clock() < self._rest[who][0]:
            return self._refuse(who, state, got)
        if not self._asking.acquire(blocking=False):
            return 409, {"error": "This computer is already asking one. Try again in a moment."}
        try:
            got = self._look(who, FRESH_S)
            if got["state"] != "ok":
                return self._refuse(who, got["state"], got)
            start = self.clock()
            ans = og_plan.ask_claude(got["setup"], text, self.run, TIMEOUT_S) if who == "claude" else self._ask_chatgpt(got["exe"], text)
            ms = max(0, round((self.clock() - start) * 1000))
        finally:
            self._asking.release()
        if ans["state"] in ("used_up", "signed_out"):
            self._rest[who] = (self.clock() + REST_S[ans["state"]], ans["state"])
            self._seen.pop(who, None)
            self.log(f"Cloud: {NAME[who]} isn't asked for {REST_S[ans['state']] // 60} minutes ({ans['state'].replace('_', ' ')})")
            return self._refuse(who, ans["state"], got)
        if ans["state"] == "ok" and schema is not None:
            ans = {"state": "ok", "text": only_json(ans["text"]) or ""}
        if ans["state"] != "ok" or not ans["text"]:
            self.log(f"Cloud: no usable answer from {NAME[who]} ({ans['state'].replace('_', ' ')})")
            return {"timeout": 504, "no_start": 503}.get(ans["state"], 502), {
                "error": {"timeout": f"{NAME[who]} took too long. Your own models carry on.",
                          "no_start": f"{NAME[who]}'s program didn't start on this computer."}.get(
                              ans["state"], f"{NAME[who]}'s answer couldn't be used. Your own models carry on.")}
        self.log(f"Cloud: {NAME[who]} answered in {ms / 1000:.0f} s ({b['why'].replace('_', ' ')})")
        return 200, {"text": ans["text"], "who": who, "ms": ms}


# ---- The one-click sign-in files for the desktop ----
CLEAR_KEYS = "\n".join(f'for /f "delims==" %%V in (\'set {p} 2^>nul\') do set "%%V="' for p in ("ANTHROPIC", "CLAUDE", "OPENAI", "CODEX"))

CLAUDE_BAT = r"""@echo off
title Offline Forge - sign in to Claude
rem Uses the Claude plan you already pay for. There is no key or password in this file.
""" + CLEAR_KEYS + r"""
cd /d "%USERPROFILE%"
call :find
if not defined EXE (
  echo Installing Claude Code from claude.ai...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://claude.ai/install.ps1 | iex"
  call :find
)
if not defined EXE goto failed
"%EXE%" auth status 2>nul | findstr /r /c:"authMethod.*claude\.ai" >nul && goto worked
echo.
echo Your browser opens now. Sign in with the account that has your Claude plan, then come back here.
echo.
"%EXE%" auth login --claudeai
"%EXE%" auth status 2>nul | findstr /r /c:"authMethod.*claude\.ai" >nul || goto failed
:worked
if not exist "%USERPROFILE%\.claude\.credentials.json" goto failed
echo.
echo It worked. Claude is signed in with your plan. The Forge sees it within a few minutes.
echo.
echo To be sure you never pay extra: open https://claude.ai/settings/usage and check that Usage credits is OFF.
echo.
echo This file removes itself.
pause
(goto) 2>nul & del "%~f0"
exit /b 0

:find
set "EXE="
if exist "%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe" set "EXE=%APPDATA%\npm\node_modules\@anthropic-ai\claude-code\bin\claude.exe"
if exist "%USERPROFILE%\.local\bin\claude.exe" set "EXE=%USERPROFILE%\.local\bin\claude.exe"
exit /b 0

:failed
echo.
echo That didn't work. Take a photo of this window and send it to Claude.
echo This file stays here, so you can run it again.
pause
exit /b 1
"""

CHATGPT_BAT = r"""@echo off
title Offline Forge - sign in to ChatGPT
rem Uses the ChatGPT plan you already have. There is no key or password in this file.
""" + CLEAR_KEYS + r"""
cd /d "%USERPROFILE%"
call :find
if not defined EXE (
  echo Installing Codex, OpenAI's own program, from chatgpt.com...
  set "CODEX_NON_INTERACTIVE=1"
  powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://chatgpt.com/codex/install.ps1 | iex"
  set "CODEX_NON_INTERACTIVE="
  call :find
)
if not defined EXE goto failed
"%EXE%" login status 2>&1 | findstr /b /c:"Logged in using ChatGPT" >nul && goto worked
echo.
echo Your browser opens now. Choose "Sign in with ChatGPT" and use the account that has your plan, then come back here.
echo.
"%EXE%" login
"%EXE%" login status 2>&1 | findstr /b /c:"Logged in using ChatGPT" >nul || goto failed
:worked
echo.
echo It worked. ChatGPT is signed in with your plan. The Forge sees it within a few minutes.
echo.
echo To be sure you never pay extra: open https://chatgpt.com/settings/usage and check that automatic reload of credits is OFF.
echo.
echo This file removes itself.
pause
(goto) 2>nul & del "%~f0"
exit /b 0

:find
set "EXE="
for /f "delims=" %%F in ('dir /s /b "%APPDATA%\npm\node_modules\@openai\codex.exe" 2^>nul') do set "EXE=%%F"
if exist "%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe" set "EXE=%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe"
exit /b 0

:failed
echo.
echo That didn't work. Take a photo of this window and send it to Claude.
echo This file stays here, so you can run it again.
pause
exit /b 1
"""


def sign_in_bat(who: str) -> str:
    """The desktop file for "claude" or "chatgpt". Write it with encoding="ascii", newline="\\r\\n". Pure + tested."""
    return {"claude": CLAUDE_BAT, "chatgpt": CHATGPT_BAT}[who]
