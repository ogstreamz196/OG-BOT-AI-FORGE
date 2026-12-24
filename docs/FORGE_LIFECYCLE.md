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
2. Unloads models, stops **only the kit's own** Ollama and only ComfyUI started from the kit's folder: by path, never by
   program name. Kit 1.9.28 (independent review): "the kit's own Ollama" is found positively (`kit_ollama_test`): an
   `ollama*` process started from the kit folder, or the one this server started (`ollama-started.json` pid) and its
   runners. The Ollama app, the OG SIGNAL ENGINE's (`Local-AI`) and any other copy are never stopped, and models are only
   unloaded from an Ollama the kit owns (`kit_owns_ollama_port`, checked by the port's owning process).
   When the OG SIGNAL ENGINE is thinking with the Forge's Ollama (its status says `ai.source: "forge"`, seen in the last 10
   minutes: `engine_shared_model`), that Ollama keeps running with only the engine's model loaded, and the answer says
   `kept_for_signal_engine`. This mostly matters on the Intel PC, where they share on purpose.
3. Checks they're really gone (`kit_engines_left`), tries once more if not, and reports `released` / `still_running`.
4. Puts back the power plan that was active before beast mode (remembered in `power-before`), or Balanced if unknown.
   The Windows power-mode slider goes back to Balanced.

`POST /og/forge` answers `{ok, on, state, released, still_running, kept_for_signal_engine}`. Only one switch runs at a time.
The desktop switch (`forge_message`) and Settings → Machines (`forgeReplyText`) show this answer: "ready for gaming" only
when the release check passed, otherwise what is still running. The desktop switch waits up to 5 minutes and, when the
drive server is slow, says it's still working instead of running a second FORGE OFF itself (only when no drive server
is running at all does it switch off directly).

## Not covered yet (next phases)

- A Print 3D model download already running finishes rather than being cancelled.
- The power-mode slider is set to Balanced rather than restored to its previous value.
- Gaming resources are only checked in tests here; nothing is verified on the owner's PCs yet (see
  `docs/HARDWARE_VERIFICATION.md` in Phase J). Owner check: press FORGE OFF, restart the Pocket, open Settings →
  Machines: it should still say game mode, and Task Manager should show no `ollama` or ComfyUI `python`.
