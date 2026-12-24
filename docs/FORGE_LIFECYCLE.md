# FORGE ON / OFF lifecycle (kit 1.9.25, Phase B)

FORGE OFF (game mode) frees the computer for gaming; FORGE ON brings the AI back. Switches: the desktop icons, Settings →
Machines, or `POST /og/forge {"on": bool}` (local, signed-in D.EV device, or the other machine over home Wi-Fi).

## States (`forge_state_of`, pure + tested)

| State | Meaning |
| --- | --- |
| `OFF` | Game mode. Stays off through restarts and kit updates until FORGE ON. AI calls get 503 so the studio uses the other machine. |
| `STOPPING` | FORGE OFF is stopping the kit's Ollama and ComfyUI and checking they're gone. |
| `STARTING` | FORGE ON: engines starting and the warm-up model loading (about 90 s at most). |
| `READY` | Ollama answers (and ComfyUI too where it's expected: docked with ComfyUI installed). |
| `BUSY` | Ready and working: a chat in the last 30 s, a render queued or a Print 3D job. |
| `DEGRADED` | On, but an engine that should run doesn't answer (the keepers restart it within ~15 s). |
| `ERROR` | The last switch failed; `forge_error` says why. Cleared by the next switch. |

Read it from `GET /og/forge` → `{on, state}` or `GET /og/status` → `forge_state` (and the older `forge_off`).

## What FORGE OFF does

1. Writes the OFF flag (`%LOCALAPPDATA%\OG-BOT\forge-off`). Everything that starts AI checks it first: engine start,
   ComfyUI keeper, warm-up, beast model download, Print 3D resume, self-repair, the job book, the stay-awake loop.
2. Unloads models, stops **only the kit's own** Ollama (never the OG SIGNAL ENGINE's, in its `Local-AI` folder) and only
   ComfyUI started from the kit's folder: by path, never by program name.
3. Checks they're really gone (`kit_engines_left`), tries once more if not, and reports `released` / `still_running`.
4. Puts back the power plan that was active before beast mode (remembered in `power-before`), or Balanced if unknown.
   The Windows power-mode slider goes back to Balanced.

`POST /og/forge` answers `{ok, on, state, released, still_running}`. Only one switch runs at a time.

## Not covered yet (next phases)

- A Print 3D model download already running finishes rather than being cancelled.
- The power-mode slider is set to Balanced rather than restored to its previous value.
- Gaming resources are only checked in tests here; nothing is verified on the owner's PCs yet (see
  `docs/HARDWARE_VERIFICATION.md` in Phase J). Owner check: press FORGE OFF, restart the Pocket, open Settings →
  Machines: it should still say game mode, and Task Manager should show no `ollama` or ComfyUI `python`.
