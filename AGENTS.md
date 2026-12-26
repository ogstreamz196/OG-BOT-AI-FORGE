<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Saving Lovable credits

The owner wants to spend as few Lovable credits as possible.

- Make code changes directly in this repo and push them; they sync to Lovable
  for free. Do not use Lovable's `send_message` or `create_project` (they run
  Lovable's AI agent and cost credits) unless the change can only be made in
  Lovable (database schema, connectors, secrets), and ask the owner first.
- Publishing (`deploy_project`) and read-only Lovable calls (`get_project`,
  `read_file`, `list_files`, `get_diff`) are fine.

## Shipping changes

The owner wants every change on `main` (the branch Lovable syncs from) after
each request, without asking. Work on the session branch, run `npx tsc --noEmit`
and `npx vitest run`, then fast-forward `main` to it (`git push origin HEAD:main`).
Never force-push. If `main` has moved on, merge it in first. If checks fail,
fix them before pushing; never push a broken build to `main`.

**Hosting (the owner, 2026-12-24: "plan is to move away from lovable").** offline.ogbot.co.uk is served by the Cloudflare
Worker `ogstreamz196-og-bot-ai-forge` (custom domain). Every push to `main` runs `.github/workflows/deploy.yml`: tsc,
vitest, the Python tests, build, `wrangler deploy` (secret `CLOUDFLARE_API_TOKEN`). A failed check means nothing is
deployed. **Don't publish with Lovable** (`deploy_project` only updates the old Lovable copy, which no longer serves the
domain). Check a deploy with the Cloudflare API (`/accounts/<id>/workers/scripts/<worker>/deployments`) and the live site.
Rollback: `docs/DEPLOYMENT_AND_ROLLBACK.md`.

## Branding

The app is **OGSTREAMZ presentz OFFLINE FORGE** (see `src/components/studio/BrandMark.tsx`);
**OG BOT** is the assistant that does the talking (chat greetings, agent, mascot logo).
Every site or app the studio builds is **"Powered by OG BOT"**: keep the badge from
`src/lib/powered-by.ts` in every preview and export (`buildDoc`, `standaloneIndex`,
Dev Workbench `previewDoc`), and add it to any new export path.

## OG BOT self-repair (the app fixes itself)
- Every error on the site is logged with full context (`src/lib/error-log.ts`) and sent to the
  drive. The drive's OG BOT (`scripts/og_self_repair.py`, local 14B models) edits this repo's
  `src/`, runs `tsc` + tests, and pushes passing fixes to `main` as author "OG BOT".
- `docs/OGBOT_MEMORY.md` is what OG BOT reads before every change. When you move a screen,
  rename a file, or add a rule the checks enforce, update its file map and rules too.
- The owner steers it from Dashboard → OG BOT repairs (tasks, ideas, view, revert) and sees or
  undoes any commit in Tools → Change history (drive endpoints `/og/git/log`, `/og/repair/*`).
- Don't add the drive kit's Python files to anything that runs in the browser; keep both kit
  files listed in `src/test/drive-kit.test.ts`.
- The drive kit ships as one file: `SETUP-OG-BOT-DRIVE.bat`, built in the browser by
  `src/lib/drive-setup.ts` from `DRIVE_KIT`. It finds the drive (the one it's on, then any drive
  with `OFFLINE AI`, then asks), writes every kit file, installs the autostart watcher and starts
  the hub. Add new kit files to `DRIVE_KIT` and the setup carries them; never let it write
  `og-drive.json` (`src/test/drive-setup.test.ts`). `DriveSetupButton` (loads the kit only on
  click) offers it wherever the drive is missed: Create, Dashboard, Settings → Drive. The top bar's
  one status pill (`EngineBadge`) opens the Setup Guide when the drive is missing, Engine Test
  when only the engine is off.
- Machines (2026-12-14): the owner has the always-on **Intel PC**, the **GPD Pocket 4** (Ryzen 9,
  32 GB) and the **RTX 5080** eGPU that the Pocket docks into; the drive stays on the dock. Kit 1.4.0
  registers each computer as its own `drive_endpoints` row (`intel` / `pocket`, `machine_id()` in
  the server, override with `"machine"` in og-drive.json). `resolveDrive` checks them all and fills
  `link.machines`; `pickBest` routes the AI to this computer, then the docked GPU, then the Intel PC.
  UI: `Machines.tsx` (`MachineDots`, `MachineList`). Setup option T installs the kit on a computer
  with no drive (`%LOCALAPPDATA%\\OG-BOT\\OFFLINE AI`); launch-hub.bat finds its root from its own folder;
  on the drive it first stops the local install's processes (and any Ollama not on the drive), so
  docking switches over by itself. Undocking: drive-watcher.ps1 stops the gone drive's processes and
  starts `%LOCALAPPDATA%\\OG-BOT\\OFFLINE AI\\OG-BOT\\launch-hub.bat auto` when no drive is left.
  Pocket 4 home (kit 1.9.1): on the Pocket, running from the drive, `home_loop` (2 min after start) runs
  `move_home`: newest ComfyUI portable (7z via tar, else 7-Zip) and Ollama zip downloaded fresh to
  `E:\\OFFLINE FORGE\\OG BOT` (`home_drive` in og-drive.json), then only the roster models (<=14B) and
  `IMAGE_FILES` copied from the drive (`plan_model_copy`, `.part` then rename). Kit 1.9.4 (the owner, 2026-12-17): AI models
  are NOT copied (the drive read one at 0.4 MB/s for hours); `pull_list` puts every CORE model and the drive's other roster
  models in `pull-these.txt` and the home's first start downloads them (`pull_pending` keeps going past failures and retries
  every 10 min; opt back in with `"copy_models": true`). Image files still copy, but one slower than 2 MB/s after 3 min
  is skipped (`SlowCopy`); Z-Image then downloads fresh. `tunnel_ok_from`: a 530 is never "working", kit + og-drive.json copied,
  missing CORE models listed in `logs/pull-these.txt` (the home's first start pulls them, then Z-Image via
  `get-comfy-models.bat <models dir>`). `switch_to_home` writes `%LOCALAPPDATA%\\OG-BOT\\home.txt`, the
  drive's `logs/home-moved`, the watcher vbs and desktop icon, then a detached PowerShell stops everything
  running from the drive and starts the watcher (home mode). Kit 1.9.5: that command comes from `switch_command` (one template;
  1.9.1-1.9.4 built it with a stray `}` so PowerShell never ran it and the Pocket stayed on the drive), and a drive server that
  starts with the move already done (`handover_due`: home.txt + the home's launch-hub.bat) hands over 2 min after start.
  Clients closing a connection early no longer print tracebacks (`QuietServer`, `CLIENT_GONE`).
  Kit 1.9.6 (smooth models): a machine with no GPU and 8 or fewer CPU threads (the Intel) is in `smooth_mode`; it reports
  `hardware.max_params_b` 4 and the `SMOOTH` roster, and `smooth_loop` pulls those models by itself (progress in
  `smooth_models`). The studio reads `max_params_b` (`setAutoCap` in orchestrator.ts) so `pickModel`/`pickRouter` stay at
  4B there, falling back to bigger models only while the small ones download. `/og/apps` → `engine.live` is the OG SIGNAL
  ENGINE's own `%ProgramData%\OG-SIGNAL-ENGINE\status.json`, filtered to `ENGINE_FIELDS` (never keys); Settings → Machines
  shows it under the engine row (`engineLine`).
  Kit 1.9.7 home Wi-Fi link (the owner, 2026-12-17: "Make the Pocket and Intel connect over home Wi-Fi without internet
  as primary connection"): each drive server says hello by UDP broadcast on 11502 (`beacon_body`, no secrets; also sent
  straight to the addresses in `og-lan.json` `seen`) and opens a second door on 0.0.0.0:11501 (`make_handler(cfg, lan=True)`)
  that only answers requests signed with its own home key (`X-OG-LAN` = ts.HMAC-SHA256 of ts/method/path, `lan_check`,
  120 s window) and never hands out keys or pairs. The studio can't call another machine's http address from the https site,
  so it asks its own server: `/lan/<id>/...` is relayed, signed (`lan_relay`). `resolveDrive` tries `/og/lan` peers first
  (`Found.lan`, `via` "wifi") and skips the tunnel for them; tunnels stay the fallback and the route for the phone. Keys
  (`og-lan.json` next to og-drive.json: key, trust, seen) are swapped once while online by the signed-in studio
  (`linkHomeWifi`, `lanTrustPlan`: `/og/lan/key` from one, `/og/lan/trust` to the other, with its home addresses); once one
  machine trusts the other it sends its own key across by itself (`lan_push_key`). Windows firewall: the server tries a
  netsh rule (private networks, local subnet); otherwise Windows asks once to allow Python. Off with `"home_link": false`.
  Kit 1.9.8 Forge ON / OFF and quick jobs (the owner, 2026-12-17: "Build both but remember only make that happen when on
  home network", "add 2 switch which is forge on n off on desktop so I can get rid of all old stuff on pocket 4"). Forge OFF
  (game mode, `set_forge(False)`): flag `%LOCALAPPDATA%\OG-BOT\forge-off` (holds until FORGE ON; since kit 1.9.25 restarts keep it off, see `docs/FORGE_LIFECYCLE.md` for the 7 states, the release check and the power plan put back;
  `forge_off_active`), unloads the models, stops the kit's Ollama and ComfyUI, power to Balanced (kit 1.9.28: only the kit's
  own Ollama, found by `kit_ollama_test` = started from the kit folder or the pid in `ollama-started.json`; models are unloaded
  only when `kit_owns_ollama_port`; when the OG SIGNAL ENGINE says it thinks with the Forge's Ollama (`engine_shared_model`)
  that Ollama keeps running with the engine's model and the answer says `kept_for_signal_engine`. The desktop box
  (`forge_message`) and the website (`forgeReplyText`) say what really happened, and a slow answer never starts a second OFF); `start_engines`,
  `dock_loop`, the ComfyUI keeper, `warm_up` and `prepare_engine` all do nothing while it's set, and `/ollama` `/comfy` answer
  503 so the studio moves the call. The drive server stays up as a small relay (home Wi-Fi, tunnel, `/og/forge` to switch back).
  Switches: `POST /og/forge {on}` (Settings → Machines → `ForgeSwitches`, phone included) and, on the Pocket 4 home,
  desktop shortcuts FORGE ON / FORGE OFF (`pythonw og-drive-server.py --forge on|off`, `forge_cli`, a box that closes
  itself). `pocket_tidy` (once per kit version on the Pocket home) makes them (`switches_script`), deletes the old
  `OG BOT AI MODE.bat` / `OG BOT AI OFF.bat` and Ollama's Startup link, and removes `old_stuff`: the first setup's
  `%LOCALAPPDATA%\OG-BOT\OFFLINE AI` and, once the home has its own models, the default `%USERPROFILE%\.ollama\models`.
  Studio: `usableForAi` skips Forge-OFF machines, and while THIS computer is off only a machine on the home Wi-Fi gets work.
  `quickShareUrl`: with the other machine on the home Wi-Fi (`helper.lan`, `helperModels` from its tags), chat calls on
  models ≤4B (`QUICK_MAX_B`) go to it, and so does any call while this machine is already running one (`mainBusy`), when it
  has that model. Never over the internet. Progress rides in `diag.move_home` of the
  heartbeat (drive_endpoints); kit 1.9.3 adds MB copied and MB/s within a file every 15 s (`copy_whole` progress),
  and Settings → Machines shows it (`moveNote`, with "no news for …" when it stalls). Opt out: `"move_home": false`. ComfyUI custom nodes (kit 1.9.2): `install_custom_nodes` downloads each drive node
  with a GitHub remote fresh (`archive/HEAD.zip`), copies the rest, always adds ComfyUI-Manager, pip-installs
  requirements with ComfyUI's python; during the move, or on the home's start (`nodes_loop`, `logs/nodes-done`). Setup option P runs the same with
  `og-drive-server.py --move-home`; option D deletes home.txt.
- Print 3D (kit 1.9.9; the owner, 2026-12-22: "I want image to 3d printable ... it cant fail", beast mode only).
  `Print3D.tsx` + `src/lib/print3d.ts`: 1-4 photos → cut out (BiRefNet) → every view framed at one scale (`frameViews`:
  matched by height) → Pixal3D (MIT) with ComfyUI's built-in Pixal3D/TRELLIS.2 nodes, shape only, `RemeshMesh` solid →
  `POST /og/print`. Out of GPU memory retries at 1024 detail. `scripts/og_print.py` runs under ComfyUI's Python: repairs,
  sizes in mm, flat base, wall thickness, then reads the saved STL back like a slicer (`slicer_ok`); a model that fails any
  check is `blocked` and `PrintDesk.file` never serves it. `/og/print/setup` downloads the models once (14.6 GB, pinned
  size + SHA-256, resumes). Older kits only update files they know, so `print_desk` fetches og_print.py itself; do the same
  for any future new kit file. Backup engine: Meshy through the hub function `forge-meshy` (source `hub/forge-meshy`,
  deployed to the OGSTREAMZ hub, checks the Forge sign-in, D.EV only, 20 credits, asks first). `image_enhancement` stays
  false: measured 2026-12-22, on = a solid shape became a hollow vase 9% too wide; off = 0.5 mm average error at 100 mm.
  Don't use Hunyuan3D: its licence excludes the UK. Mesh tests in test_og_drive_server.py need
  `pip install trimesh networkx manifold3d pymeshfix fast_simplification`; they're skipped without them.
- Print 3D styling (kit 1.9.15; the owner, 2026-12-22: "add colour texture and base just like meshi", "set printer to h3c",
  "finer details", "add a prompt along with the images"). Printer list starts with the **Bambu Lab H3C** (330 × 320 × 325 mm, nine
  tools; `PRINTERS`/`BED` in print3d.ts = `MIN_WALL_MM`/`BED_MM` in og_print.py). `PrintStyle.tsx` + `src/lib/print-style.ts`:
  one palette number per triangle of `preview.stl` (never reorder that file), photo colours by projection, brush, fill, undo;
  textures use the same formulas in `FINISH_GLSL` and `finish_height`; base outlines and name letters are made in the browser.
  `POST /og/print {style:{from,...}}` makes a new job: `apply_style` starts from the checked model.stl, unions everything, runs the
  same final check and writes a 3MF with `m:colorgroup` colours on every triangle (Bambu Studio ignores them if the file says
  it came from BambuStudio). Accuracy: `RemeshMesh` project_back 1, smooth_iters 0 (measured: 100% of a 0.8 mm groove's depth
  kept, was 57%), `relax` after slimming, 3 tries and the best outline match wins (`compareOutline`).
  Words: Pixal3D only reads pictures, so "Describe a change" edits the photos first with FLUX.2 Klein 4B (`editWorkflow`, `EDIT_MODELS`,
  Apache 2.0), front first, then the other sides follow the changed front; the owner sees the photos before any 3D work.
- **Print 3D runs on the Pocket 4 from start to finish (kit 1.9.29; the owner, 2026-12-24: "Jobs from my phone should get
  sent to laptop to be processed").** The studio only uploads the photos to ComfyUI and posts `/og/print {make, session}`
  (`makeModel` in `src/lib/print3d.ts`): the cut-out graph, one [full, medium] shape graph pair per try, height, printer.
  `PrintDesk.start_make`/`_make` (`og_print.py`) then runs the cut-out, cuts each object out on black (`og_print.py --cut`
  under ComfyUI's Python, same framing as `frameViews`), builds each try (medium detail when full runs out of memory),
  checks it and keeps the best (stops at the first that passes). The job book follows it (`checking`), so the phone can
  sleep or close and Job history / the chat opens the model on any device. Stop: the job book's stop is checked every poll
  and cancels the ComfyUI run.
  Meshy and photo changes are still led by the studio.
- Viewing Print 3D without the card (the owner, 2026-12-23: "I know beast mode is not connected but I should still be able to view"): never lock the
  whole screen. Only making or changing a model needs `beastVerified`; photos, words, settings, the finished model, recolouring and plain downloads
  always work. The chat keeps the finished view itself (`seen`: report + preview.stl), so it opens with every computer off; older chats read it
  from whichever computer has it (`findPrint`, Pocket first, also in game mode). `lockNote` says what to do. The same goes for any new tool.
  Models always show in colour (the owner, 2026-12-25), on every printer: `savedViews` fetches the coloured sides with `findPrint` when a model is opened
  or was kept white, and `PrintStyle` paints only a model nobody has coloured. Undocked, the STL and a 3MF without colours still download.
- One-click files (the owner, 2026-12-22: "generate 1 click batch file for me anytime u want me to do something on
  intel", "Same for pocket 4"): never give the owner a command to type or copy on either PC. Do it in the kit; if Windows
  needs an administrator, the kit puts a `.bat` on that PC's desktop that asks for permission (UAC), does the job, says
  whether it worked and removes itself. First one: kit 1.9.10 `lan_firewall_bat` ("OG BOT fix home link.bat", the
  "OG BOT home link" firewall rules, home network only), made only when the server couldn't add its own rule.
- Kit 1.9.11 tuning (the owner, 2026-12-22: "fix the 14B model loading on Intel ... make it truly beast mode"):
  `warm_up` never loads a 14B in smooth mode (and counts as use: the idle check used to drop the warm model a minute after
  every start, on both PCs); docked models stay loaded 60 min unused (`idle_minutes`). `start_engines` notes the settings and
  pid of the Ollama it starts (`logs/ollama-started.json`) and restarts, once, one that runs with other settings. Every render
  unloads Ollama first, whoever loaded it. Don't send `num_ctx` from the studio: a different size reloads the model.
  `set_power` also sets Windows' Best performance mode (newer laptops ignore the High performance plan) and logs what
  really happened. `awake_loop`: the Intel never sleeps by itself, the Pocket not while the AI works. Smooth mode allows two
  loaded models. Self-repair on the Intel uses the docked Pocket's card over the home Wi-Fi (`chat_over_wifi`), else waits;
  nowhere does it start during a render (`repair_ready`). A cut-off Print 3D download carries on after a restart (`print_resume`).
- Kit 1.9.12: `intel_cleanup` removes the 14B models from the smooth computer once (owner approved 2026-12-22; marker
  `logs/big-models-removed`). `diag.storage` in the heartbeat lists drives (free/size/kind) and AI folder sizes by label
  (`ai_places`); read it before moving or deleting anything on the owner's PCs.
- The Pocket's home moves to D: (kit 1.9.12; the owner, 2026-12-22: "where ever it is, move it to d drive, create new folder and
  organise properly"): `relocate` (from `home_loop`) copies `OFFLINE FORGE\\OG BOT` while the Forge runs, tries the copy
  (`new_home_works`), then `switch_to_home`; the new home's `finish_relocation` compares every file by SHA-256 before it removes the
  old folder. Never onto a plug-in drive or without space (`drive_refusal`, shown in Settings → Machines). Restarts resume it.
  Kit 1.9.13: `switch_to_home`'s detached PowerShell never ran on Windows (both moves only finished at a restart). `run_switch` now
  starts this program again with `--switch-to` (`cmd /c start`, like `restart_self`); `switch_helper` stops the old home, starts the
  new one and goes back if it doesn't answer in 4 minutes (`logs/switch-failed-<version>`). Never use DETACHED_PROCESS for PowerShell.
- Kit 1.9.14: `remove_ollama_app` removes the separate Ollama app from the Pocket's C: once (owner approved 2026-12-22), only when the
  Forge's own Ollama starts; `%LOCALAPPDATA%\Ollama` (its chats and settings) stays. The Intel needs its Ollama app: never there.
- Kit 1.9.16: `disk_map` (Pocket only, once a day, read-only) measures what fills C:; `diag.storage.system_drive.biggest` in the
  heartbeat. Program folder names only, never file names, the account name or what's inside personal folders. Ask before deleting any of it.
- Kit 1.9.18 job history (the owner, 2026-12-22: "if I exit or move between devices I can see job history or current sessions"):
  `scripts/og_jobs.py` (`JobBook`, loaded by `kit_module`) keeps `logs/jobs.json` on each computer. `/og/jobs` GET, POST `{job, project}`,
  `{stop}`, `{remove}`; the other computer's copy arrives over the home Wi-Fi (`{copy}`, that door only). Studio: `src/lib/jobs.ts`,
  `JobHistory.tsx` (Tools → Job history, top bar, Recent jobs on Create). Every `queueComfy` call passes a tag (`extra_data.og`: id, kind, title,
  total); work with several steps uses `leadJob` and calls `close`. Closing a screen never cancels a render. A 3D print left halfway is
  checked by the computer itself (`_check_alone`). New job types: add the tag, nothing else.
  Also 1.9.18: only real work counts as AI use (`real_use`), not the studio's 15 s status checks.
- Kit 1.9.19 C: clean-up (the owner, 2026-12-22: "Yes clear", Pocket home only): `scripts/og_clear.py` (`Clearer`, from `clear_loop`) clears, once
  each, Gradle's caches (never its settings), crash files, npm's download cache and the recycle bin. `Windows.old` needs an administrator:
  "OG BOT clear old Windows.bat" on the desktop looks for personal files first, clears nothing if it finds any (or can't open a folder), else
  runs Windows' own Disk Cleanup for that one item. Results: `diag.storage.cleared` (`freed_gb`, `waiting`, `windows_old.state`: waiting for
  one click / found / gone / mostly / failed). `found` means ask the owner. Nothing else on C: is approved.
  Kit 1.9.21: every step is saved as it goes (`doing`, `notes`, `diag.clear_note`) and the recycle bin has a time limit; 1.9.20 freed 15 GB, then said nothing.
- Kit 1.9.22 chat history (the owner, 2026-12-22: "sessions/chats history like chatgpt or claude ... so I can continue previous chats with each tools"):
  `src/lib/chats.ts` (store + syncing), `chat-db.ts` (IndexedDB), `ChatSidebar.tsx`, `ChatFrame.tsx`; on each PC `ChatShelf` in `og_jobs.py` (`/og/chats`, files under `logs/chats`).
  A tool keeps its work in `useChatState(chat, key, init)`, not `useState`, and says what to save with `defineTool` (`plainTool` for plain data); running-job refs use `chatRef`.
  Photos and data are stored once under their SHA-256 (64 MB each). Two devices changing one chat makes two chats, never an overwrite. Deletes reach a PC that was off when it's back.
  A finished 3D model itself stays in the print folder; the chat holds its id, the photos, words, colours, texture and base. Chats never leave the owner's devices and PCs.
  Create starts a new chat (`newChat(tool, state)`); don't pass prompts as props. A new tool needs: `defineTool`, `ChatFrame`, and a line in `TOOLS` + the loaders in `ChatSidebar.tsx`.
- Website testing before "done" (the owner, 2026-12-22): after every AI edit, and on "Test the site", `checkSite` (`src/lib/site-check.ts`) reads the code, then opens
  the site in two hidden sandboxed frames (1280 and 390 px) where `site-probe.js` presses every button, fills and submits forms, and looks for blank pages, dead buttons and links,
  missing pictures, errors and sideways scrolling. What fails goes back to the model (2 tries), then it says plainly what is left.
  Nothing leaves the frame: sends other than GET, form posts, popups, sound and storage are answered inside. A press that got a made-up answer isn't judged. A button only counts as dead with no listener and no effect.
  Every frame that shows a site uses `frameDoc`, not `buildDoc`: it adds storage and a `<base>`, without which "#section" links open the studio inside the preview.
- Kit 1.9.20 card file (the owner, 2026-12-22: "use the 5080 for all analysts when free"): OG BOT's signal engine asks Ollama straight, so it reads
  `%ProgramData%\\OG-BOT\\gpu.json` (`cards_loop`, every 5 s; the other PC hears `card` in the hello) for which card is free: not rendering
  (or within 3 min of it), not chatting, not in game mode. The idle check asks Ollama when it last answered (`ollama_last_used`),
  so the engine's work keeps the model loaded. The reading side is `gpu-seat.ts` + `local-ai.ts` in the OG BOT repo.
- Kit 1.9.23 (the owner, 2026-12-22: "Give me a 1 click file on desktop to run"): the Intel gets "OG BOT reconnect signal engine.bat" (`reconnect_step`) until its
  signal engine has updated (it then writes `ENGINE_STATUS`). It opens the PC engine page, then runs OG BOT's `?file=reconnect-setup`. Progress: `diag.reconnect`.
- Kit 1.9.24 beast coder (the owner, 2026-12-23: "download new model when it connects"): `gpt-oss:20b` (`BEAST` in og-drive-server.py) is
  4-bit mixture-of-experts, about 13 GB, so it fits the 16 GB card like a 14B: `FITS_LIKE_B` (kit) and `FITS_LIKE_B`/`sizeB` (orchestrator.ts)
  must list the same tags. `beast_loop` downloads it the first time beast mode is on (`beast_on`: tier ultra + rtx5080), never offline, in game
  mode, during a render or with under 25 GB free (`beast_pull_ready`); progress in /og/status and the heartbeat as `beast_models`, shown in
  Settings → Machines (`beastNote`). Then it's the warm model docked (`pick_warm_model(beast=True)`) and leads `code` and `flagship` in PREFS;
  the router and quick helpers stay on small models. The studio switches to it once, from the old default only (`PROMOTE`/`promotion` in
  models.ts), never over a model picked by hand. gpt-oss thinks first: `thinkingFor` sends `think: "low"` and adds 1536 to `num_predict`
  so a capped answer is never empty; never send `think` to other models. Never on the Intel (smooth cap 4).
  Kit downloads from this repo send the self-repair key (`github_auth`, raw.githubusercontent.com/ogstreamz196/ only, never logged), so the
  kit keeps updating if the repo goes private; `diag.update_key` in the heartbeat says (true/false) whether each computer has one.
- AI mode colours (the owner, 2026-12-17: "so I can easily know status without going to check"): `aiMode` in
  BeastMode.tsx sets `html[data-ai-mode]` from the drive server in use: `intel` = blue, `laptop` (Pocket 4 undocked) =
  red/blue + silver, `docked` = the gold beast theme, `off` = standard OG colours (styles.css). The top-bar badge says
  INTEL MODE / LAPTOP MODE / BEAST MODE.
- Beast mode = the ultra tier (RTX 5080 docked): `set_power` (High performance / Balanced via
  powercfg), 32k context (never ComfyUI `--highvram`: on 16 GB it made renders stream the model over the dock cable); `dock_loop` restarts Ollama when the tier changes. Models switch on/off: `idle_loop` unloads Ollama/ComfyUI
  models after `idle_unload_min` (15) unused; `/og/engine/prepare` (from `prepareEngine` in Image
  Studio and Build chat) hands the GPU over early. The app's beast look turns on only when
  `beastVerified` (the drive server in use reports tier ultra + rtx5080), via `BeastModeRoot` in __root.
- The kit updates itself (kit 1.8.0+): each computer's drive server checks this repo's
  `scripts/` on GitHub every 30 minutes and installs a newer `VERSION` by itself (checked,
  backed up, restarted; engines keep running). So whenever you change any kit file, raise
  `VERSION` in `og-drive-server.py` and update `scripts/kit-version.json`
  (`src/test/kit-version.test.ts` fails until you do). The owner should never have to run the
  setup again. `restart_self` must never wait for open
  connections (kit 1.8.1/1.8.2 hung there and took both machines offline): it closes the port and
  exits, and the new server retries the port (`bind_server`, daemon threads). Safety net (kit 1.8.3):
  the drive watcher checks the drive server every minute and, after two misses, runs
  `launch-hub.bat server` (stops a hung server, starts a fresh one, no window). A kit update also
  refreshes and restarts the installed watcher (`refresh_watcher`). Kit 1.8.4: `main()` binds the
  port before anything else, so a second copy quits before opening a tunnel (a dying copy's address
  used to overwrite the live one), and `register` re-saves the live address every 5 minutes
  (`HEARTBEAT_S`). launch-hub only stops a drive server that started over 3 minutes ago.
  Kit 1.8.6: the tunnel survives drive-server restarts and kit updates. cloudflared writes to
  `logs/cloudflared.log` (a file, not a pipe), its pid and address are saved in `tunnel.json`, and the
  next server reuses it (`AdoptedTunnel`); `restart_self` never stops it. A new quick-tunnel address
  takes several minutes to reach public DNS, and devices that look it up early cache "not found", so
  never change the address unless cloudflared has exited. The self-check (`tunnel_alive`, 401 = alive, or
  Google public DNS knows the name) reports; kit 1.9.3: only when public DNS (`public_dns_status`) has said
  "no such name" for 30 minutes in a row (`tunnel_dead_step`, `TUNNEL_DEAD_S`) is the tunnel replaced (Cloudflare
  had dropped the Pocket's address and it sat dead for hours). Every registration carries `hardware.diag` (kit, tunnel_ok, cloudflared error lines):
  read it in `drive_endpoints` when a machine is unreachable. The machine list says "connecting"
  for a machine that checked in within 7 minutes but can't be reached yet.
- The 16 GB RTX 5080 holds one big job at a time (kit 1.8.2): before a render the drive server
  unloads Ollama's models (`gpu_handoff` / `free_ollama_vram`), and the next chat asks an idle ComfyUI
  to drop its models (`/free`). `comfy_keeper_loop` restarts ComfyUI when it stops (3 tries per
  10 minutes, then it reports `comfy.state` "crashed" with the last log error); Image Studio shows that
  state (`comfyOffNote`) and reconnects by itself every 10 s.
- OG BOT's trading apps on the owner's PCs (kit 1.8.7; the owner, 2026-12-16: "ogbot signals can always be
  online through the connection to Intel too. If copy bot turns off let it remote turn on through this route").
  The drive server watches the **OG SIGNAL ENGINE** (Windows task, `schtasks /run`) and the **OG SIGNAL BOT
  copier** (`og_copier.py`; started again from its own starter .bat, learnt from the running window, or the
  Startup shortcut "OG SIGNAL BOT.lnk"). `apps_keeper_loop` turns either back on after two minute-checks off
  (at most 3 starts in 30 minutes, `apps_keeper_step`), unless keep-on is off (`apps.json`). Remote control:
  `GET/POST /og/apps` (D.EV only, `{app, action: start|stop|keep}`; starting also sets keep-on, stopping the
  copier turns keep-on off). UI: Settings → Machines → "OG BOT on your PCs" (`OgBotAppsPanel`). Both apps
  belong to the OG BOT repo; this kit only checks, starts and stops them. Members' bots never use this route.
  Kit 1.9.55 (2026-12-25): the engine's task belongs to the system account, so `schtasks` can answer "Access is denied" to the drive
  server. That is `blocked`, never "missing": `engine_view` then goes by the engine's own status file (fresh = under 3 minutes) and
  sets `needs_permission`, which the keeper skips and the panel shows (`appStateText`). Running its installer again
  registers the task afresh, which removes any start permission given to the owner's account.
- Gallery pictures over the internet: the tunnel refuses requests without the D.EV token and a plain
  `<img src>` can't send one, so show creations with `CreationImage` / `CreationDownload`
  (`useCreationSrc` loads them signed in and shows them from memory). Never put a drive URL straight in
  an `<img>`.
- Nothing relies on one machine: Ollama calls fail over to the other machine (`failoverUrl`).
  There is no model split across machines (the owner removed it: too slow).

- **Security (kit 1.9.26, Phase C part 1)**: local requests must use `127.0.0.1`/`localhost` and, if a browser sends an Origin,
  an allowed one (`local_refusal`; only offline.ogbot.co.uk and localhost, no Lovable address since 1.9.27). Sign-ins
  are cached until the token's own expiry at most. Home Wi-Fi requests are signed over the body with a one-time nonce (both
  PCs need the same kit). Error reports are redacted (`redact` in `src/lib/error-log.ts`). See `docs/SECURITY_REMEDIATION.md`.
- **Pinned downloads (kit 1.9.30)**: `PINNED`/`check_download` in og-drive-server.py, node commits via `git_head`,
  model revisions + SHA-256 in `get-comfy-models.bat`. Never add a `releases/latest` or `archive/HEAD` download (a test fails).
- **Job inbox on the Intel PC (kit 1.9.31; the owner, 2026-12-24: "Intel should receive every job and hold it in a queue to
  distribute it to gpu when docked"; outsourcing: "Wait for the dock", so nothing goes to a paid service by itself).**
  `scripts/og_queue.py` (`JobQueue`, loaded by `job_queue` via `kit_module`) keeps jobs in `logs/queue/<id>.json`.
  `/og/queue` GET / POST `{kind:"print", title, session, photos:[{name, png}], make}` / DELETE `/og/queue/<id>`. `inbox_loop`
  (every 20 s, only once a job has been queued) asks each trusted home Wi-Fi machine's `/og/status` (`inbox_ready`: tier ultra,
  Forge on, ComfyUI up; a docked one with ComfyUI down is nudged through `/comfy/queue` so its keeper starts it), then
  `inbox_send` uploads the photos into its ComfyUI and posts the same `/og/print` plan the studio would: oldest first, one at a
  time, 3 tries, photos dropped once handed over. Studio: Print 3D shows "Queue it on the Intel PC" when the RTX 5080 is away
  (`queueBody`, `sendToQueue`, `listQueue`, `queueLine` in print3d.ts) and lists the Intel's jobs (Cancel while waiting, Open
  once made). Only Print 3D for now: add a kind to `KINDS` and a sender for more. Tests: `scripts/test_og_queue.py`.
  Print 3D also waits up to 3 minutes for ComfyUI to start (`waitForComfy`) and names the real reason when it can't.
- **Chat on the Create page (the owner's handover, 2026-12-24).** `src/lib/create-chat.ts` (pure, tested) sorts each message in Auto and
  Chat: chat (reply only), discuss (reply, then a tool plan that waits for Start) or create (one clear request, starts straight away,
  no "are you sure?"). Plain rules go first (`sortMessage`), then a small local model (`pickRouter`) whose JSON reply is checked by
  `parseReply` (wrong shape = plain chat, unknown tools dropped, claims that a job started removed) and `settle` (unsure = chat;
  never start on a guess). In Chat mode a model's "create" waits as a one-step plan. "Make me a picture of…" also starts the render
  (`go` in ImageGen's chat, once). `MAKE_TOOLS` is the real tool list: add a new making tool there; `dev` ones never reach a
  customer's plan or the prompt. While a render runs the chat answers on the processor (`num_gpu: 0`), so it never takes the card's
  memory from the job. Talks are saved as the `chat` tool in chats.ts. Image / Song / Video / Website skip all of this.
  With "Claude plans it" ticked, a "make me…" request runs Claude's plan straight away (60 s at most, then OG BOT); a looser
  description still shows Claude's card with Go.
- **Claude plans Create ideas (kit 1.9.32; the owner, 2026-12-24: "This screen should be claude included to decide how best
  to handle prompt with modal selection").** `scripts/og_plan.py` (`Planner`, loaded by `planner()`): on a PC where CoDUB's
  one-click setup put Claude Code (`%ProgramData%\CoDUB\codub-worker.json`: path + sign-in token), `POST /og/plan {idea, machines,
  models}` (D.EV only) runs `claude -p` in an empty folder, one turn, every tool disallowed, the idea marked as data; `parse_plan`
  keeps only a known studio (image/song/video/build/print), an installed model and a real machine. `/og/status` says `planner`.
  Studio: `src/lib/planner.ts` + Create. In Auto with "Claude plans it" ticked (saved per device), CREATE shows Claude's plan
  (studio, machine, model, sharper prompt, steps) with Go / Let OG BOT decide / Cancel; any failure falls back to OG BOT's
  own router. Claude only plans: the local models do all the work. Never log or send the token anywhere but Claude Code's env.
  Also 1.9.32: Create re-checks the AI every 15 s and, when machines are on but the AI isn't answering, says that (game mode
  or still starting) instead of "Turn on a machine".
- **Claude usage warning (kit 1.9.33; the owner, 2026-12-24: "warning when usage is reaching limits @30%", 30% left).**
  `Planner.usage` (og_plan.py) reads the Claude plan's usage with the same sign-in every 10 minutes in the background
  (`usage_now`, `read_usage`: the window with the least left); `/og/status` → `claude_usage {left, window, resets_at, warn}`;
  Create shows a warning at 30% left or less. The reading uses Claude's own usage address and may stay empty if that sign-in
  can't read it. Telegram warnings would go through CoDUB's Intel worker (pc_poll), which lives in the OG BOT repo.
- **Meshy makes customer samples for now (the owner, 2026-12-24: "We use meshi until my version is build properly n
  tested").** Print 3D's main button is "Make it with Meshy" (still asks before spending credits); the Pixal3D route is
  "Make it on my GPU (testing)". Swap them back once the owner says the GPU version is ready.
- **Print 3D request fixes (kit 1.9.35; the owner, 2026-12-24, screenshot: "Make it printable" said "printer must be h3c, ...").**
  The drive server now reads chunked request bodies (`read_chunked`; before, a body with no Content-Length was read as empty).
  `PrintDesk.start` says "The request reached this computer empty" for an empty one instead of the printer message, and takes a
  make plan sent without its `make` wrapper. The Intel's job inbox (`inbox_send`) sends `{"make": plan, session}`; before, it sent
  the plan's fields flat, which the Pocket couldn't make. A refused `/og/print` is logged with its length and keys. Tests:
  `scripts/test_og_print_start.py`, `test_chunked_bodies_are_read`.
  Kit 1.9.36 (the owner: "It doesnt need to look for h2c printer, it needs to make a file optimised for it", "Do the minimum
  criteria by default so it never fails"): the printer setting only says which printer the file is made for. `print_settings`
  never refuses: an unknown or missing printer means the H3C (0.4 mm), a missing height 100 mm, and a height outside 5-1000 mm
  is brought inside. Only a request with nothing to make is refused.
  Kit 1.9.37: a refused `/og/print` shows what arrived (bytes, encoding, type, keys) in the error itself. Kit 1.9.38: `body_json(limit)`;
  the job inbox reads up to `BODY_MAX` because a queued job carries its photos (a 2 MB cap read it as empty: "kind must be print").
  Kit 1.9.40 (the cause of "got 1564779 of 22457"): one handler object serves every request on a kept-open connection, and
  `body_bytes` kept the first body for all of them. `handle_one_request` now forgets it before each request and clears a body
  nobody read. Never keep per-request state on the handler without resetting it there. Test:
  `test_each_request_on_a_kept_open_connection_gets_its_own_body`.
- **Self-repair key box (kit 1.9.39; the owner, 2026-12-24: "Build the paste-in key box").** Settings → Machines → "OG BOT
  self-repair key" (`SelfRepairKey` in Machines.tsx): one paste, sent to each PC's `POST /og/repair/key {token}` over its encrypted
  link (`keyRoute`: a home Wi-Fi peer is reached by its `public_url`; the Wi-Fi door refuses this route). `SelfRepair.set_key`
  (og_self_repair.py) checks it's a GitHub token, asks GitHub it can see the repo (`check_key`), saves it in og-drive.json and uses it
  at once; `""` removes it. Answers and logs never contain the key; the website never stores it. Tests: `test_og_tasks.py`, pairing.test.tsx.
- **OG BOT does tasks from GitHub (kit 1.9.34; the owner, 2026-12-24: "Only give it task u know it can handle and also
  verify the outcome so we know the reliability for next time").** Owner-opened issues labelled `ogbot-task` (`File: src/...`
  lines name the files) become self-repair ideas (`pull_tasks`, `task_from_issue`); the result goes to branch
  `ogbot/autofix-gh-<n>`, never main, and back on the issue (`task_comment`). Review it, add a test of the outcome, merge or
  reject, and log it in `docs/OGBOT_RELIABILITY.md`. Give it small single-file tasks with an exact expected result.
  Kit 1.9.46: owner tasks go before website error reports in the self-repair queue (`next_jobs`).
  Kit 1.9.47 (Forge #46, jobs never lost, made twice or brought back): every Intel hand-over sends the queue job's id as
  `request` and the Pocket's `PrintDesk` remembers which print each request started (`logs/print-requests.json`), so a
  hand-over sent again after a lost answer gets the same print. A job that couldn't be handed over keeps its photos and has
  Try again (`POST /og/queue/<id>/retry`, `retryQueued`). In the job book a stopped job stays stopped (a render ComfyUI accepts
  for it later is cancelled) and `leadJob` numbers every message (`seq`): an older one never opens a finished job. Tests:
  `scripts/test_og_job_order.py`.
  Kit 1.9.48 (Forge #54): done, failed and stopped are over (`JOB_OVER`). A later numbered update can only name the model; a late
  queued render is cancelled; `checking` opens a finished job only for a new colours/base check (`styled`, a print id it hasn't seen,
  `checks`), never a stopped one; "interrupted" can still resume. Print desk receipts fail closed: a receipt that can't be saved, or
  work that can't start, refuses the job (503) and leaves neither behind, and a receipt counts only while its work runs here or its
  `report.json` exists (`_receipt`), otherwise the job is taken again.
  Kit 1.9.41 (songs and videos): `scripts/og_media.py` (`MediaDesk`, loaded by `media_desk`) holds the pinned model downloads
  (`PACKS`), the films (`logs/films/<id>.json`) and the join (PyAV from ComfyUI's own Python). Graphs are built in
  `src/lib/media-gen.ts`: check a changed one against a real ComfyUI `/prompt` before pushing. `status()["pace"]` is the measured
  seconds per clip for each engine, size and clip length; never show a time estimate from anything else. Tests:
  `scripts/test_og_media.py`, `src/test/media-gen.test.ts`.
- **Private job inbox (kit 1.9.51; the owner, 2026-12-25: "Make this possible so I can communicate with you to send stuff to
  forge").** Use this for anything with the owner's or a customer's photo: this repo is public, so photos must never go on a branch
  or an issue. `public.forge_inbox` in the Forge's own database (`docs/sql/2026-12-25-forge-inbox.sql`) holds `print` and `video`
  jobs; anon can't read it. To send a print: crop the photo to the object, save it as PNG, write a spec with a `look` (you are the vision
  model: name, angle, real size), `bun scripts/forge-send.ts spec.json > job.sql`, then run job.sql with the database's admin access.
  `height_mm` is the standing height, not the longest side. The docked machine (`private_inbox_loop`, `scripts/og_inbox.py`) asks
  every 30 s with its pairing key (`claim_forge_job`), checks the job with `og_queue.clean_job`, runs it on the print or film desk, shows
  it in Jobs and reports with `report_forge_job`. Read it back with
  `select state, note, result - 'picture' from forge_inbox where id = '...'`; `result.picture` is a JPEG (base64) of three views.
  Set `state = 'cancelled'` to stop one. A job's body (the photos) is wiped when it ends. The Forge's OFF switch pauses it.
  A failed job is a new row, never an edit. Tests: `scripts/test_og_inbox.py`, `src/test/forge-send.test.ts`.
- **Build has a manager (kit 1.9.56; the owner, 2026-12-25: "it needs to think like a website developer but manager role so it
  distributes task to other models in the forge ... adding jobs to the queue ... then give the media back").** `src/lib/site-manager.ts`:
  each Build request that isn't a small tweak (`wantsBrief`) gets a brief (writing tasks, pictures, at most one clip and only when
  asked) from the chosen local model; Claude (`/og/plan` with `site`, `site_prompt`/`parse_site` in og_plan.py) writes it at most
  once per chat, only for a whole site (`isBig`), never for a hand-over from Create, and not at 30% usage left. The writer then does
  the tasks in order. `src/lib/site-media.ts`: pictures are project files `media/<name>.jpg` holding a data URL; models only ever see
  `codeOnly(files)`; `buildDoc` puts them in, ZIPs hold real files, app builds get `inlineMedia`. `orderMissing` turns every grey
  box, made-up address or missing file into an order (a soft backdrop that carries its own prompt, so stopped or failed ones are
  picked up by the next request or "make the pictures"). `src/lib/site-studio.ts` makes them through the normal ComfyUI/film queue,
  after the page is tested, and `workspace.fillIn` places each one (undo steps too). Don't send `workspace.files` to a model
  without `codeOnly`. Tests: `site-manager.test.ts`, `test_site_brief` in test_og_plan.py.
- **Video job inbox (kit 1.9.50; the owner, 2026-12-25: "Build the Forge video job inbox now").** A cloud Claude can give
  the Forge a picture-to-video job. Steps: (1) `bun scripts/forge-video-job.ts spec.json out/` builds `job.json` with the
  studio's own clip graphs (`filmBody` in media-gen.ts) and names the PNG pictures `og-video-<id>-<n>.png`; (2) commit the
  folder as `inbox/<name>/` on the `forge-inbox` branch, or a `claude/...` branch named in a `Ref: claude/...` line
  (`video_ref`, never main); (3) open an issue labelled `forge-video` from the
  owner's account with the line `Job: inbox/<name>/job.json`. The Intel (`machine_id == "intel"`, Forge on, self-repair key
  saved) reads the owner's open ones every 10 minutes (`video_pull` in og-drive-server.py), queues each as kind `video` in
  its job inbox (`clean_video`, `video_job` in og_queue.py; others' issues and odd paths ignored), answers QUEUED or
  REFUSED on the issue and closes it; `has_source` stops one issue being queued twice. The hand-over (`inbox_send_video`)
  uploads the pictures to the docked Pocket's ComfyUI and starts a film there (`film_body`, id `q-<queue id>`; a 409 from
  a resent hand-over counts as taken), so it shows in Jobs like any video. Pull the result from the Pocket's Jobs.
  Tests: `scripts/test_og_queue.py` (VideoTests), `VideoInboxTests` in test_og_drive_server.py, forge-video-job.test.ts.
- **Print 3D works out what the object is first (kit 1.9.42; the owner, 2026-12-24: "It squashed the crap out of what was
  originally a smart car ... use some ai to determine what the object is ... and also add colour").** `src/lib/object-look.ts`:
  `qwen3-vl:8b-instruct` (`VISION_MODEL` = `SEES` in the kit, Apache 2.0, downloaded docked by `beast_loop`, never a chat model) names
  the object, its real size, the angle of each photo and its colours; the owner can correct the name and sizes ("OG BOT sees").
  `planSides`: Pixal3D only understands sides exactly a quarter turn apart, so a photo taken at an angle is never used as the front;
  FLUX.2 Klein draws the missing straight-on sides from it (`draw` in the make plan, `sidePrompt`), and one side is mirrored when both
  are the same. In `og_print.py`: `_draw`/`_cut` (a drawn side is set to the real width for its height, drawn again once if it's far
  off), `prepare --real` (`fit_real`: puts squashed proportions back, up to 1.8x, else `wrong_shape`), `photo_match` + `try_score` (the
  try that looks most like the photos wins; stops early only at 0.9), and `view-<side>.png` files that the studio paints the model from
  (`madeViews`). Without the vision model it still builds, and says so. Meshy models get the same proportions fix. Tests:
  `scripts/test_og_print_real.py`, `src/test/object-look.test.ts`.
  Kit 1.9.44 (the owner, 2026-12-24, two failed prints): their photos were phone screenshots, so `src/lib/photo-tidy.ts` cuts the
  black bars off when a photo is added (`trimBars`) and zooms in on the object with the vision model's box (`zoomTo`) before the
  cut-out, so a car parked next to it stays out. In `og_print.py`, walls that are too thin are thickened where they are thin (`thicken`)
  and a surface nothing can close is filled in on a grid (`rebuild`) instead of stopping. Only stop when those fail too.
  Kit 1.9.45 (the owner, 2026-12-25: "Download the model it wants if my beast mode can handle it"): `WRITES` (qwen2.5:14b, the Song
  card's lyric writer) is downloaded by `beast_loop` with the beast models. A chat call that moves to the other PC asks for that PC's closest
  model (`swapModel`, `backupInit` in drive-link.ts), and the Song card retries once with the answering PC's own model (`streamOllamaAnyModel`).
  Kit 1.9.43: never trust one size from the AI. Measured on a Smart ForTwo: looking gave a car 15% too narrow, recalling by name one 10-30%
  too long, while the drawn sides were within 4% (the side view had been told the real proportions; not yet measured without). `lookAt` asks both ways (`sizes`), and `settle_size` takes the middle vote of those two
  and what the sides (or, with none, the shape itself) show. A size the owner types is one `real` size and is believed. Don't put the
  AI's guessed proportions in `sidePrompt`: the drawing must stay an independent vote.
  Several photos (the owner, 2026-12-24: "4 photos of the same car from different angles ... spot the same object in each image and work out
  more details"): one look at all of them together gives each photo's angle, which way the front points (`noses`), what it adds (`adds`) and
  whether it is the same object (`same`; a stranger is left out and the screen says so). `planSides` sorts photos by what they show, not
  by the box they were added to, and `drawFrom` gives the photo editor the two best photos of each missing side.
  Angles come from yes/no questions about one photo at a time (`lookAngles`, `angleFrom`): asked about four at once, the model called an
  angled front "rear". A photo counts as straight on only when a single face shows; any doubt means the side is drawn.
- **Cars (kit 1.9.52, PRINTME3D `experiments/2026-12-25-beast-mode.md`)**: `isCar(look)` marks the plan `car: true`. A car's missing sides are
  always drawn (`canDraw`), also in queued jobs: `make.drawn` carries the better plan and `start_make` uses it when the photo editor is there.
  `og_print.py --car` squares it with the bed, then `car_faults` blocks one that isn't car shaped or has a wheel missing or off the ground. A
  queued job sent without a look first has no `kind`, so it gets no car check.
- **PrintCess doll look (`src/lib/doll-look.ts`)**: `dollPlan` draws a chunky doll from one photo with the photo editor, then its back and sides
  from that doll, and builds the shape from those four drawings. The photo itself never shapes it. Sent with `doll: true` in `scripts/forge-send.ts`;
  not in the studio or shop yet. Always send `who` (skin, hair or head covering, clothes, all with colours):
  without it the editor drifts to pale skin and its own colours. Never name extras (glasses, hats) as examples: it adds them to people without any.
- **Picture jobs (kit 1.9.53)**: the private inbox also takes `picture` jobs (`clean_picture`, `Desk.draw_only`): the photo editor changes a sent
  picture and the results come back as JPEGs in `result.pictures`. Print jobs send back the views they were built from in `result.views`.

- **Queued prints in job history (kit 1.9.54, Forge #49)**: "Queue it on the Intel PC" sends the same close-ups of the object
  (`closeUp`) and builds from the same photos (`sameObject`, `keep` in `queueBody`) as the immediate route, plus a job id (`session`,
  `newJobId`). When the Intel hands it over (`inbox_send` adds `title`), the Pocket's `/og/print` opens that job's history entry
  (`JobBook.received`, never over a job that exists) and follows the check like any print; a print nobody leads ends done as soon
  as its model passes. Tests: `QueuedPrintHistory` in `scripts/test_og_job_order.py`, `src/test/queue-plan.test.ts`.
- **Stuck image engine (kit 1.9.57; the owner, 2026-12-26: "VBAR allocation failed")**: ComfyUI's dynamic VRAM can lose its hold on the
  card on Windows, and then every render fails until ComfyUI restarts (Comfy-Org/ComfyUI#16225). `fix_comfy` restarts it with
  `--disable-dynamic-vram` (`logs/comfy-steady`; since 1.9.58 only when stuck twice in a day) once no render is running; the keeper spots it in `comfyui.log`
  (`comfy_sick`), and Print 3D restarts it and runs the same step again (`_comfy_run`). At most 3 an hour. The kit also no longer updates
  itself in the middle of a render or a print (`kit_must_wait`).
- **One big job at a time, and room to work (kit 1.9.58; the owner, 2026-12-26: "fix the error. If theres to much going on at once then use
  a queue system. Also optimise [use] of my vram")**: a print stopped on "DefaultCPUAllocator: not enough memory" (RAM: the Pocket has 24 GB). Causes: prints
  never unloaded the chat model, the photo editor's models stayed while the shape was built, and 1.9.57's steady way keeps whole models in RAM.
  Now `CardLine` (og_print.py) gives the RTX 5080 to one print or film at a time, first come first served, "Waiting in line: N jobs before it",
  stoppable, 10 waiting at most; checks and colours have their own line (`bench`) and never wait for it. `make_room(stage)` runs before every
  ComfyUI step of a print or film: the chat model goes, and models are dropped when the kind of step changes (draw / shape / picture / clip), never
  between steps of one kind. Out of memory: everything unloaded and the same step again, then ComfyUI restarted, then medium detail. ComfyUI crashing mid-step is
  noticed after 90 s (`GONE`). A stuck engine gets a plain restart first; the steady way only when stuck twice within a day, for a day (`next_start`).
  While a print or film runs, `chat_waits` answers 503 for big chat models (the studio uses the Intel) and 423 for the vision model, which
  `lookAt` waits out (`onWait`). Never load a model on the Pocket for a new feature without going through these.
- **Prints that don't look like the photo (kit 1.9.58; the owner said yes, 2026-12-26)**: a match under 55% (`MATCH_LOW`, in og_print.py and print3d.ts; good ones
  measured 75-93%, a wrong one 27%) sets `report.unlike`. It stays viewable and downloadable, but the screen says "Check it before you print it", Job history shows
  the warning and the inbox doesn't call it ready.
- **One brain across both PCs (kit 1.9.59; the owner, 2026-12-26: "make this laptop ... the main brains of beast mode when activated. intel becomes a slave worker
  but continues signal engine. when gpu undocked, everything goes back to being intel in charge")**. The rules are in `docs/INTERFACE_CONTRACT.md`; change that first.
  `og_brain.py`: the docked Pocket leads after 20 s (its hello says so, the Intel believes it); undocked, off, away or in game mode the Intel leads. This replaces the older
  "this computer first" order for an undocked Pocket: `offloadOrder` puts the Intel first. The dock is looked at every 5 s (`brain_loop`).
  `og_queue.py`: one job list, copied to both PCs (`share_queue`), handed out by the PC in charge (`queue_step`). A start has a `request` id, so it happens once; a job
  cut off by undocking goes back in line. `og_worker.py`: small text jobs on the Intel (`/og/work`), never while the signal engine thinks.
- **No extra cost, ever (the owner, 2026-12-26: "dont want any additional cost")**. `og_cloud.py` runs Claude Code and Codex signed in to the owner's own plans (`/og/cloud`).
  Never add API keys, credits or pay-per-use services. Nothing is asked at 30% of the allowance or less, or when it can't be read. Kit tests that need big model files
  use `testkit.grow`: a plain `truncate` writes every byte on Windows and filled the owner's disk with 40 GB.
