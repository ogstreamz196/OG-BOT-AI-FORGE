# One brain across both PCs: the contract (2026-12-26)

The owner: "make this laptop and processing power from gpu be the main brains of beast mode when activated. intel becomes a
slave worker but continues signal engine. when gpu undocked, everything goes back to being intel in charge ... alongside
claude and chatgpt." Types for the studio: `src/lib/brain-types.ts`. Change this file first, then the code.

## Rules that always hold
- Exactly one machine is in charge (`leader`). Docked RTX 5080, Forge on, steady for 20 s: **pocket**. Otherwise **intel**.
  The Intel takes over at once when the Pocket says it has no card, or when it isn't heard for `LAN_PEER_TTL_S`.
  A machine that hears nobody leads itself (`solo`). Both work it out from the same hello, so they agree without a vote.
- The OG SIGNAL ENGINE stays on the Intel, whoever leads. Nothing here stops, restarts, slows or reconfigures it.
- A job runs once. Every start carries a `request` id; the GPU machine ignores one it has already started.
- Local models first. Claude and ChatGPT only for: a big plan, a second opinion the owner asks for, or a local model that failed.
- **No extra cost, ever** (the owner, 2026-12-26: "i dont pay anything more then im currenty paying"). Claude and ChatGPT run only
  through their own programs on the owner's PCs (Claude Code, Codex), signed in to the plans the owner already has. No API keys, no
  credits, no pay-per-use service. Any API-key variable is removed before either program starts. When a plan's allowance is low or
  used up, it's skipped and the local models carry on.
- Never sent to a cloud AI: photos, files, trading data, keys, sign-ins, addresses of the PCs. Text a job needs, nothing else.
- FORGE OFF (game mode) still means no AI work on that machine.
- An older kit on the other PC must keep working: every new field is optional to the reader.

## Files and owners (nobody edits another part's files)
| Part | Files |
|---|---|
| A leader | `scripts/og_brain.py`, `scripts/test_og_brain.py` |
| B job list | `scripts/og_queue.py`, `scripts/og_jobs.py`, `scripts/test_og_queue.py`, `scripts/test_og_shared_queue.py` |
| C Intel worker | `scripts/og_worker.py`, `scripts/test_og_worker.py` |
| D cloud | `scripts/og_plan.py`, `scripts/test_og_plan.py`, `scripts/og_cloud.py`, `scripts/test_og_cloud.py`, `src/lib/cloud-ai.ts`, `src/test/cloud-ai.test.ts` |
| E picker + screens | everything else under `src/` that it needs, plus `src/lib/brain.ts`, `src/test/brain.test.ts` |
| Joining | `scripts/og-drive-server.py`, `scripts/og_print.py`, `scripts/og_media.py`, `scripts/testkit.py`, `scripts/kit-version.json`, `AGENTS.md`, `TODO.md`, this file |

Kit Python files: standard library only, Python 3.12, no import of `og-drive-server.py`; everything from outside (clock, log,
network, Ollama) is passed in, so tests need no machine.

## A. `og_brain.py`
```python
STEADY_S = 20
class Brain:
    def __init__(self, me: str, clock=time.time, log=print): ...
    def update(self, gpu: bool, forge_off: bool, peers: list[dict]) -> dict   # returns view(); call every 5 s
    def view(self) -> dict
    def hello(self) -> dict          # {"gpu": bool, "off": bool, "leader": id} merged into the UDP hello
    def take_event(self) -> str | None   # "leading" | "following" once per change, else None
```
`peers`: `[{"id", "gpu": bool|None, "off": bool|None, "card": str|None, "at": epoch}]`, only machines heard lately. An older kit
sends no `gpu`: `card is not None` then means docked.
`view()`: `{"leader": "pocket"|"intel", "me": id, "leads": bool, "mode": "beast"|"intel"|"solo", "since": epoch, "why": plain words, "workers": [ids]}`.
It is `/og/status` -> `brain`.

## B. The shared job list
`JobQueue` keeps its current methods. New:
```python
JobQueue(folder, log=print, me="intel")
q.news(peer: str) -> list[dict]        # jobs the other PC doesn't have in this version (photos included until finished)
q.told(peer: str, items: list[dict])   # it has them now
q.copy(items: list) -> int             # take the other PC's versions; higher `rev` wins, then later `updated`
q.running() -> list[dict]              # state "sent", not finished
q.settle(jid, outcome)                 # "done" | "failed" | "cut_off"; cut_off goes back to waiting, first in line
```
- Every job has `rev` (+1 on each change), `updated`, `attempt` (0, 1, ...). `request` for a start = `id` when attempt is 0, else `id + "-r" + attempt`.
- Photos stay until the job is finished (they used to go at hand-over), so a job cut off by undocking can start again.
- Only the leader calls `tick`. `cut_off` is a machine or card that went away, never a real render error. At most 3 cut-offs, then failed.
- New kind `image`: `{kind:"image", title, graph, photos?, session?}`; `graph` is a ComfyUI prompt, checked with `graph_inputs`, 400 KB at most.
- New state `done`. `public(job)` also gives `attempt`, `machine`.

## C. `og_worker.py` (small jobs on the Intel)
```python
class Worker:
    def __init__(self, ask, busy, models, clock=time.time, log=print): ...
    # ask(model, messages, max_tokens, schema) -> str ; busy() -> bool (signal engine thinking) ; models() -> installed tags
    def add(self, body) -> tuple[int, dict]      # POST /og/work  {kind, prompt, system?, max_tokens?, schema?} -> {id, state}
    def get(self, wid) -> tuple[int, dict]       # GET /og/work/<id> -> {id, state, text?, error?, model?, ms?}
    def cancel(self, wid) -> tuple[int, dict]    # DELETE /og/work/<id>
    def tick(self) -> str                        # one job at a time, called every second
    def view(self) -> dict                       # {"waiting": n, "doing": kind|None, "done_today": n} -> /og/status `worker`
```
Kinds: `sort`, `title`, `prompt`, `alt`, `text`, `json`. States: waiting, working, done, failed, cancelled. Models up to 4B only.

## D. Claude and ChatGPT, on the owner's plans only
`scripts/og_cloud.py`, run by the drive server on whichever PC is signed in:
```python
class Cloud:
    def __init__(self, log=print, run=subprocess.run, clock=time.time, claude=None): ...   # claude: og_plan.find_setup
    def status(self) -> dict     # {"claude": {"ready": bool, "low": bool, "note": str}, "chatgpt": {...}} ; cached, never slow -> /og/status `cloud`
    def ask(self, body) -> tuple[int, dict]   # POST /og/cloud {who, prompt, system?, schema?, why} -> {text, who, ms}
def sign_in_bat(who) -> str      # one-click desktop file: installs the official program if it's missing, opens its own sign-in
```
- Claude: `claude -p` without tools, one turn. ChatGPT: `codex exec`, read-only, nothing kept, in an empty folder.
- Only a ChatGPT/Claude *plan* sign-in counts as ready. An API-key sign-in is never used. Sign-in files are never opened, only seen to exist,
  or the program's own status command is asked.
- 429 `{error, low:true}` when the plan's allowance is used up; 503 when that PC isn't signed in. One ask at a time per PC.
`src/lib/cloud-ai.ts`: `cloudStatus(peers)`, `askCloud(who, opts)` (finds the signed-in PC), `cloudOn(who)`, `setCloudOn(who, on)` (on by default).

## E. Picker and screens
`src/lib/brain.ts`: `brainOf(link)` (the leader's view, from whichever PC answers), `whoDoes(task, ctx) -> {where:"leader"|"worker"|"wait"|"claude"|"chatgpt", why}`,
`askWorker(peer, body)`. Undocked, AI chat goes to the Intel; heavy media goes to its list (`/og/queue`) with "It starts when the RTX 5080 is docked".
Settings -> Machines: who's in charge and why, jobs waiting, Claude and ChatGPT switches (ready, needs sign-in, or allowance low). Existing look and components only.
