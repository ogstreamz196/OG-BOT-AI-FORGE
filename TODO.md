# OGSTREAMZ presentz OFFLINE FORGE · to-do list

_Powered by OG BOT._ Live at **https://offline.ogbot.co.uk**. Everything runs from the drive
(`<drive>:\OFFLINE AI\`); the website is only the front end. Last updated 2026-12-25.

Legend: **[you]** = needs you (hardware, accounts, settings) · **[dev]** = code work Claude can do ·
P1 = next, P2 = soon, P3 = polish.

---

## In progress
- **[you] One brain across both PCs (2026-12-26, kit 1.9.59)**: run "SIGN IN TO CLAUDE" and "SIGN IN TO CHATGPT" on the desktop once, check that paid extra usage is off in both
  accounts, then undock and dock the RTX 5080 once to see it change hands.
- **[dev] P3**: pictures that Build orders with no card docked could wait in the job list too (today they wait in the site).
- **claude/pensive-brown-rwwwns (2026-12-25, for PRINTME3D)**: the one-time print test (`scripts/og_printtest.py`, kit 1.9.49) is out. It makes five example prints on the idle RTX 5080 and reports in `drive_endpoints.hardware.diag.print_test`. Next: read the results. Code is merged, so files are free to edit.









(Infrastructure directive: Phases A, B and C part 1 done; the rest below are not started. Any Claude may take the next one: put your line here first.)

## Open for any Claude (2026-12-25)

- **Done (kit 1.9.58, 2026-12-26): job line, memory clearing and the "does not look like your photo" warning** (AGENTS.md "One big job at a time"). **[you]** make your car print again.

- **Done (kit 1.9.50): Claude can queue Video jobs on the Forge** (`forge-video` issues → Intel job inbox → Pocket film desk; AGENTS.md "Video job inbox"). Needs the self-repair key saved on the Intel.
- **[dev] P1 Car Forge challenge:** queued through the new inbox (issue labelled `forge-video`); score the results against Meshy + LTX in OG-BOT `shared/dot-claude` `docs/agent-share/2026-12-25-ogstreamz-car/07-forge-challenge/`. **[you]** keep the Intel on with Forge ON and dock the Pocket.

## Recent visual handover (2026-12-24)

- **PR #62 (2026-12-25)**: existing Vault Admin Apps navigation in D.EV Tools and Settings → Workspace & data; original colours, customer-preview gate and existing Vault access checks unchanged. 497 unit tests, typecheck/build, 245 executed Python tests (21 skipped), and 3 responsive Chromium profiles passed. Merge `9afd8e5f`; [deploy 51765915645](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51765915645) and [appearance 51765915488](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51765915488) green. Independently verified live exact SharedGallery, routes and Settings bundles; no actual Vault account, private catalog/file, storage or hardware operations. Gallery file import and Vault explorer are separate follow-ups.

- **PR #45 (claim #43)**: accurate installed app icons from existing original OG BOT mascot (`public/og-bot-logo.png`, verified existing 256px source blob). Opaque 192/512 any and separate 192/512 maskable PNGs, 180px Apple touch, truthful existing 64px favicon. Maskable artwork stays wholly inside the central 40%-radius safe circle; original icon SVG fallback, app metadata/identity and all install/runtime behavior unchanged. Initial [51628154412](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51628154412) 462 Vitest, TypeScript, build, all three Chromium sizes and actual decoded pixel dimension/opacity/safe-zone checks passed; artifact `17785856548` three launcher contact sheets reviewed (64/32px and circle masks). Final exact CI and live release evidence tracked in PR #45. No AI generation, native build, account, hardware or paid actions.

- **Chat on the Create page: done** (all of the handover's A to E). Tests: `create-chat.test.ts`, `create-chat-ui.test.tsx`; browser run at 390 and 1440 with a stand-in PC. Left: **[you]** try it on the real PCs, as the small model's wording hasn't been seen there yet.

- **PR #42 (claim #40)**: studio top bar 44px minimum button targets and keyboard focus, compact existing engine pill, graceful ellipsis, responsive optional-control grouping, no original palette/label/order/callback/status behavior changes. Additive appearance checks measure six customer targets and visible extra buttons, pointer-center visibility, independent keyboard tab order and focus, no offscreen/overlapping controls. Initial [51598977388](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51598977388) passed 399 tests, TypeScript, build and Chromium at each viewport; [artifact 17772993510](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51598977388/artifacts/17772993510) top bar screenshots reviewed across customer, D.EV, Intel and laptop synthetic states. Final exact verification and live release in PR #42. No real hardware, auth or engine calls.

- **PR #39 (claim #35)**: Create planner presentation, original palette only. Usage warning, labelled planning choice, structured proposed studio/machine/model/prompt/steps, distinct 44px keyboard-accessible Go/fallback/Cancel actions, clearer AI-starting note. No planning, usage threshold, route, model, API or action behavior changes. Synthetic local fixture validates one in-memory planning request, checkbox/Auto behavior, long text wrapping, three action targets, keyboard Cancel and unchanged draft, never touches real models/AI/credits. Initial [51595343142](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51595343142) passed 399 tests, TypeScript, build and three Chromium sizes; initial artifact `17772481066` (9 new screenshots reviewed). Final exact `663d37c0` passed [51595948480](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51595948480), artifact `17770744514` (12 planner screenshots reviewed); merged `9b64d39e`, [Cloudflare deployment 51596504819](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51596504819) succeeded, Worker `ab88c0d5-0afa-4c05-83a9-fec256dc9034`. Independently verified live `routes-DR7WEva5.js` planner markers; issue #35 closed.

- **PR #38 (claim #34)**: Settings → Machines per-device lifecycle cards, seven plain-language states and older/unknown kit fallback. Hardware overview no longer infers memory release from the off flag; `forgeReplyText`, existing ON/OFF callbacks, discovery, API and backend unchanged. Synthetic two-machine fixtures cover every state, button visibility/keyboard focus, no horizontal clipping, no real switch requests. Initial [51590945791](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51590945791) 399 Vitest, TypeScript, build, all 3 sizes, new lifecycle screenshot artifact `17770064409` reviewed (15 new screenshots). Final exact head `5f2bdb20` passed [51591575005](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51591575005), artifact `17771367140` (15 lifecycle screenshots reviewed); merged `479c6004`, deploy [51594469140](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51594469140) green, Worker `4561b788-ea14-4a04-977d-24de531a32ad`. Independently verified `Machines-C4xUtINa.js` at live domain; issue #34 closed. Actual hardware release not tested.

- **PR #33 (claim #32)**: original-palette Settings AI model catalogue, Account & device, Workspace & data presentation. Responsive model card groups, readable long names/specs, labelled 44px controls, visible keyboard focus and device facts. Machines and Print3D untouched; model/engine/drive/account/workspace action behavior unchanged. Exact integrated `e78bb002` (preserving latest queue/kit/Print 3D changes) passed [51586204690](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51586204690): 396 Vitest tests, TypeScript, build, 390×844/844×390/1440×900 Chromium with synthetic local model marks, all model groups/representative controls reachable, no card clipping/overlap, keyboard focus and prior workbench/Create/Machines preserved. Artifact `17767673357`: 58 screenshots, 12 new Settings screenshots reviewed. Final overview screenshots and handover rerun exact CI; release coordination in issue #32. No live model install/remove/default/reset, sign-in or hardware operation. Final integrated `8bc9b3f5` passed [51588270900](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51588270900) (399 tests, three viewports; artifact `17769341410`); merged `01882fff` and Cloudflare deployment [51588704670](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51588704670) passed. Successor release `44a4c372` independently verified at the live custom domain with `Settings-pLUlr4q-.js` and all new UI markers; [deploy 51588998213](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51588998213). Issue #32 closed.

- **PR #31**: original-palette Build chat presentation, adaptive project/model header, 44px attached-image and chat/edit review controls, readable long prompt and diff, scroll-reachable quick ideas, reduced-motion support; no chat/engine/project/file/AI/Undo behavior, theme or backend changes. Initial tested visual and browser head `6dff302` passed [run 51583270017](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51583270017): TypeScript, 391 Vitest tests, build, 3 responsive Chromium sizes, synthetic local project, attach/remove fixture, actual offline hero edit/diff/keyboard Undo, long prompt and split. Artifact `17766952144`: 46 screenshots, 17 new Build views individually reviewed. Exact integrated `5cbf47cf` passed [51584058637](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51584058637) with 396 Vitest tests and 46 reviewed screenshots; merged `3de38d56`. [Cloudflare deploy 51584565225](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51584565225) published Worker `9863ce7d-210e-4ec9-8501-9bfd6b5c4375`; live exact `Chat-BBSxsvy2.js` independently verified. No real account, network mutation, AI service or hardware used.

- **PR #30**: Dev Workbench original-palette presentation, compact readable mode cards, 44px labelled editor/toolbar targets, independent keyboard-operable file close buttons, short-screen scroll reachability, and accessible long file names. No generation/model/chat/drive/file/preview/security behavior, theme switch, or deployment workflow changed. Runtime and isolated appearance verification head `dc77cbf` passed [run 51580563642](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51580563642): TypeScript, 391 Vitest tests, production build, three responsive Chromium profiles, 23 screenshots manually reviewed (artifact `17765666644`), real synthetic file create/edit/preview/keyboard close, Chat/Split, no network mutation or browser exceptions. A separate local-only Dev context keeps sandboxed iframe testing isolated and asserts zero service-worker registrations; original appearance guard retained. Final exact head `fc3b637` passed [51581073640](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51581073640) with 29 screenshots, then merged `06c7f8a6`; Cloudflare deploy [51581614226](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51581614226) succeeded, Worker version `898bd681-28c4-421e-a9b2-db4e7bdb5928`, independently verified public `DevWorkbench-2kp9PJ5Y.js` bundle. No real account, model, drive or device was connected.

- **PR #29**: original-palette Create workspace and Machines Settings polish, scoped to layout, hierarchy, spacing, keyboard focus and responsive cards. No alternate appearance, control changes or infrastructure. TypeScript, 391 unit tests, build and screenshots at 390×844 / 844×390 / 1440×900 passed on initial head `111730f` (CI run [51494176034](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51494176034)); all six screenshots reviewed. Final code/test head `805282c` passed [run 51494619934](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51494619934), including scroll reachability and 44px setup action sizing; all nine final screenshots manually reviewed (artifact `17730622056`). Cloudflare deploy and live custom-domain check are separate release gates. Physical machines not switched during UI verification.
- **[dev/Claude] Forge reply safety follow-up:** `forgeReplyText` currently reaches “Off: memory freed, ready for gaming” after a successful response with no `still_running`/kept model when `released` is omitted (only explicit false is rejected). Review whether the API contract should require `released: true` for that message; preserve existing retained OG SIGNAL ENGINE model and still-running messages and add behavioral tests. UI PR #29 does not modify this helper, behavior, or its tests.

## 🛠 Infrastructure directive (owner, 2026-12-24): phases B–J, one PR each

Read `docs/INFRASTRUCTURE_AUDIT.md` first (baseline, the 10 confirmed audit findings with today's line numbers, and the plan).
ChatGPT owns the visual redesign: don't restyle screens; give new controls a typed API instead.

- [ ] **[dev] A2: PR checks workflow**: frozen `bun install`, tsc, vitest, pytest, build on every PR; `permissions: contents: read`.
- [x] **B: FORGE ON/OFF state machine (kit 1.9.25)**: OFF survives restarts, 7 states in `/og/forge` + `/og/status.forge_state`, release check, power plan put back. Left: cancel a running Print 3D download, restore the power-mode slider (`docs/FORGE_LIFECYCLE.md`).
- [x] **B safety (kit 1.9.28)**: FORGE OFF stops and unloads only the Forge's own Ollama, keeps the OG SIGNAL ENGINE's model when
  it shares the Forge's Ollama, and the desktop switch and website say what really happened (no more "memory freed" when it
  wasn't, no second OFF when the server is slow). Left: restore the power-mode slider, cancel a running Print 3D download.
- [ ] **[you] Check FORGE OFF on the Pocket**: press FORGE OFF, restart, open Settings → Machines: still game mode; Task Manager shows no ollama / ComfyUI python.
- [x] **[ChatGPT/UI] Show `forge_state`** in Settings → Machines (PR #38): all seven lifecycle states with plain-language descriptions; older/unknown kits report that details are unavailable. No inferred memory release or control changes.
- [x] **C part 1 (kit 1.9.26)**: OF-001 (address + Origin checks, only this studio's Lovable sites), OF-005, OF-009, home Wi-Fi body signing + one-time nonce (`docs/SECURITY_REMEDIATION.md`).
- [x] **Moved off Lovable (2026-12-24)**: offline.ogbot.co.uk is served by Cloudflare (Worker custom domain), deployed by
  GitHub Actions on every merge into `main` after the checks. Old Lovable A record removed (backup in
  `docs/DEPLOYMENT_AND_ROLLBACK.md`). **[you, optional]** In Lovable, remove offline.ogbot.co.uk from the project's domains;
  later Claude can delete the `_lovable.offline` TXT record (kept for now so rollback stays easy).
- [x] **Print 3D runs on the Pocket 4 by itself (kit 1.9.29)**: the phone only sends the photos; close it and open the model on the laptop from Job history. Left: photo changes ("change the photos with words") and the outline match still need the studio open.
- [x] **Print 3D works out what the object is first (kit 1.9.42)**: real proportions, missing sides drawn, best try kept, colours from every side.
- [x] **Print 3D keeps every part (kit 1.9.49)**: parts just off the model (a car's wheels) are pinned on, and mending no longer drops them. Before this a car came out without its four wheels and was marked ready.
- [x] **Print 3D no longer stops on thin or broken shapes, and copes with phone screenshots (kit 1.9.44)**. Left: the owner remakes the Smart on the docked Pocket.
- [x] **Smart car made on the docked Pocket** through the private inbox (2026-12-25): right shape, passed, rough edges on the back window, bumpers and windscreen base.
- [ ] **Beast mode fixes from the print test** (PRINTME3D `experiments/2026-12-25-beast-mode.md`), in this order: (1) and (2) done in kit 1.9.52 and proved: the muscle car now stands straight on four wheels (match 0.89); (3) smooth jagged edges; (4) keyrings: crop to the charm, leave keys out, raise the face; (5) thicken thin props like a skateboard; (6) done: no more false black dots in the small pictures.
- [ ] **PrintCess doll look**: works on two made-up people (2026-12-25; whole dolls printable, thinnest part 2.8 mm). Left: have the look AI write `who` from the photo (skin, hair or head covering, clothes with colours; shown to the customer to check), try long hair and a real photo the owner supplies, then use it in the PrintCess order step.
- [ ] **[you] Try Print 3D from the phone**: start it, lock the phone, open the studio on the laptop: Job history shows it running on the Pocket, then the model opens.
- [x] **C part 2 (kit 1.9.30)**: every download pinned to an exact version and checked by SHA-256 (ComfyUI, Ollama, cloudflared, custom nodes at their installed commit, image models); self-repair treats error reports as untrusted (`docs/SECURITY_REMEDIATION.md`).
- [ ] **[dev] C part 3 (small)**: a local session token for the studio.
- [ ] **[dev] D: storage**: OF-006 atomic project saves + backups; OF-007 IndexedDB with migration.
- [ ] **[dev] E: one model-fit check for every route** (`src/lib/orchestrator.ts`), resource-aware queue.
- [ ] **[dev] F: local-first**: escalation package + owner approval before any paid AI; usage counters.
- [ ] **[dev] G: self-repair 2.0**: branch + PR only (`push_main` off by default), checked git exit codes, real states (OF-002, OF-010).
- [ ] **[dev] H: service worker + network** (OF-008), adaptive polling. **I: split og-drive-server.py gradually.** **J: `docs/INTERFACE_CONTRACT.md` for ChatGPT, simulated hardware tests, owner's Windows checklist.**

## ☀ GOOD MORNING (2026-12-17): what happened overnight and what to do

- **Intel PC**: stayed on all night, updates itself to kit 1.9.5. The studio shows **blue / INTEL MODE** while it's the one doing the AI.
- **Pocket 4**: the move to `E:\OFFLINE FORGE\OG BOT` finished at 03:01 (engines, custom nodes, image models). Only the
  switch-over failed (a typo in the command, fixed in kit 1.9.5).
- **[you] Turn the Pocket on and sign in.** Its watcher now starts OG BOT from E: by itself (it ignores the drive). It updates
  to 1.9.5, then downloads its AI models fresh from the internet (Settings → Machines shows "On E: · downloading AI models,
  3 of 9"). If nothing starts within 2 minutes, double-click **OG BOT AI MODE** on its desktop.
- **[you] Dock the RTX 5080 when you want images/video**: the app turns **gold / BEAST MODE**. Undocked Pocket = **red/blue
  silver / LAPTOP MODE**.
- **Intel PC now uses smooth AI models (kit 1.9.6)**: it downloads qwen2.5-coder:3b, qwen3:4b, phi4-mini, llama3.2:3b,
  qwen2.5:3b, gemma3:4b and qwen2.5:1.5b by itself (about 15 GB) and the studio picks only these on it, so answers come fast.
  Settings → Machines also shows the **OG SIGNAL ENGINE** line (scanning/paused, which AI it's using, last seen).
- **Home Wi-Fi link (kit 1.9.7)**: the Intel and the Pocket now talk over your home Wi-Fi first, internet only as backup.
  **[you, once]** If Windows asks whether to allow Python on private networks (on either PC), click **Allow**, and make
  sure the Wi-Fi is set to **Private** in Windows. Then open the studio once while online so the two swap keys; Settings →
  Machines shows "on · over home Wi-Fi".
- **FORGE ON / FORGE OFF (kit 1.9.8)**: on the Pocket 4's desktop. FORGE OFF stops the AI and frees the memory (and
  the RTX 5080) for gaming; the Intel PC keeps doing the AI over the home Wi-Fi. FORGE ON brings it back (since kit 1.9.25 a restart keeps it off).
  Same buttons in Settings → Machines, also from your phone. The old "OG BOT AI MODE/AI OFF" icons and the old copy of
  OG BOT on the Pocket are removed by themselves.
- **[you, optional] Check the drive's health** (CrystalDiskInfo): it read one model at 0.4 MB/s. Once E: works without it,
  you can wipe the drive's copy.

## ▶ NEXT TIME YOU SAY "DRIVE IS CONNECTED" (do these first, in order)

- [ ] **[check] Beast coder gpt-oss 20B (kit 1.9.24)** — no action needed: within 30 min of the Pocket being on and online, it updates to 1.9.24;
      the first time the RTX 5080 is docked (beast mode) it downloads `gpt-oss:20b` (about 13 GB) by itself, then loads it and the studio switches
      its coder to it once. Settings → Machines shows where it's up to. Then give it one real build and compare it with qwen2.5-coder:14b; to go back,
      pick qwen2.5-coder:14b in Settings → AI models (it stays picked).
- [ ] **[you] Before making this repo private** — check both computers report `update_key: true` (Claude can read it from `drive_endpoints`):
      that's the self-repair key the kit now also uses to download its updates (kit 1.9.24). Without it a private repo stops the kit updating.

- [ ] **[check] Pocket 4 moves itself to E: (kit 1.9.2)** — no action needed: with the drive plugged in, the Pocket updates to 1.9.2 within 30 min and moves to `E:\OFFLINE FORGE\OG BOT` by itself (fresh engines and ComfyUI custom nodes, only the models it uses). Claude can follow it in `drive_endpoints.hardware->diag->move_home`. 2026-12-16 17:37 UTC: engines + custom nodes done, copying models, file 2 of 97 since 16:38 (slow USB read, about 2-3 MB/s if it's the 9 GB coder model). Intel PC updated itself to 1.9.2. When it's done, check the Forge with the drive unplugged, then wipe the drive's copy if you like. 2026-12-16 21:28 UTC: still on file 2 of 97 since 16:38 (no news for 5 h) and its internet address had been dropped by Cloudflare; kit 1.9.3 restarts the copy with MB/s progress (Settings → Machines) and replaces a tunnel gone from DNS for 30 min. 2026-12-17 02:03 UTC: still 0.4 MB/s on that file; the owner chose to download models fresh: kit 1.9.4 skips copying AI models (the home downloads them) and skips any image file slower than 2 MB/s. 05:30: the move finished at 03:01 but the switch-over command had a brace bug, so the Pocket kept running from the drive; kit 1.9.5 fixes it and hands over by itself 2 min after it installs.

- [ ] **[you] Kit 1.5.0 on every machine** — run the 1-click setup: **D** on the Pocket 4 while docked (updates the drive), **T** on the Intel PC (say Y to start with Windows) and **T** on the Pocket 4 undocked (say N; use the desktop icons). Copy `og-drive.json` into each local kit folder for remote access. Docking switches the laptop's own AI mode off and undocking switches it back on, by themselves (kit 1.4.2).

Claude: when the owner says the drive is connected, walk them through this list before anything else.

- [ ] **[you] Update the drive kit** — Setup Guide → *Drive kit* → *Download 1-click setup* → double-click it with the drive plugged in.
      It finds the drive and updates `<drive>:\OFFLINE AI\OG-BOT\` (new: `og_self_repair.py`; updated: `og-drive-server.py` 1.3.0 — Setup Guide shows if your kit is out of date).
      Then restart the drive server (replug the drive, or close and reopen the launcher).
- [ ] **[you] Give OG BOT its self-repair key** — make a GitHub fine-grained token for
      `ogstreamz196/OG-BOT-AI-FORGE` only, permission *Contents: read and write*. Setup Guide →
      *Pair this drive* → paste it in *Self-repair key* → put the new `og-drive.json` next to
      `og-drive-server.py` → restart. (The key only lives on the drive, never on the website.)
- [ ] **[check] Self-repair is ready** — Dashboard → *OG BOT repairs*: no yellow "needs" warning
      (Git and Bun download themselves the first time, give it a few minutes online).
- [ ] **[check] Live hardware** — Tools → *Hardware*: real GPU %, VRAM, temperature, CPU, RAM, and
      the loaded model under *Loaded in memory now*.
- [ ] **[check] Change history** — Tools → *Change history* lists real commits; *View* opens a diff.
- [ ] **[test] OG BOT's first job** — *Give OG BOT a task* with something small and harmless
      (e.g. "On the Settings screen, make the section titles a little bigger"). Watch it go
      waiting → on it → fixed, check the site after Lovable publishes, then try *Revert this fix*.
- [ ] **[you + Claude] ComfyUI missing models** (Z-Image Turbo template) — download into
      `<drive>:\OFFLINE AI\ComfyUI_windows_portable\ComfyUI\models\`:
      `z_image_turbo_bf16.safetensors` → `diffusion_models\`,
      `qwen_3_4b.safetensors` → `text_encoders\`, `ae.safetensors` → `vae\`.
      Then fix Image Studio's "No Flux files found" together.

## 1. Set up once (you)

- [ ] **[you] Hide Lovable's badge** — Lovable editor → project → Settings → *Hide 'Lovable' badge*
      (it covers the Preview tab on phones).
- [ ] **[you] Put the drive kit on the drive** — Setup Guide → *Drive kit* → *Download 1-click setup*, double-click it (it writes to
      `<drive>:\OFFLINE AI\OG-BOT\` (keep that folder name: the watcher looks for it).
- [ ] **[you] Python on the drive** for the drive server: ComfyUI portable's `python_embeded`, or the
      Windows "embeddable" Python unzipped to `<drive>:\OFFLINE AI\python\`.
- [ ] **[you] Turn on plug-in autostart** — done by the 1-click setup (run it once per laptop).
- [ ] **[you] Pair the drive for remote access** — sign in with Google (D.EV) → Setup Guide →
      *Pair this drive* → put `og-drive.json` next to `og-drive-server.py` → replug.
- [ ] **[you] Supabase AI FORGE OFFLINE → Authentication → URL Configuration** — press *Save* on
      Site URL `https://offline.ogbot.co.uk` (redirect URLs are already added).
- [ ] **[you] Pull any roster models you don't have yet** (all ≤14B):
      `phi4:14b`, `gemma4:12b`, `mistral-nemo:12b`, `qwen2.5:7b`, `deepseek-r1:8b`, `hermes3:8b`.
- [ ] **[you] For music videos:** ComfyUI portable in `<drive>:\OFFLINE AI\ComfyUI_windows_portable\`
      on the Pocket; the song and video models download by themselves (kit 1.9.41).
- [ ] **[you] Suno:** pick an API provider, then enter its endpoint + key in Music Video Studio → A.
- [ ] **[you] Optional cleanup:** delete the old Cloudflare Worker `ogstreamz196-og-bot-ai-forge`
      (no longer serves the domain).

## 2. First real-hardware test (you run it, report back; Claude fixes)

These are built and unit-tested but have never run on Windows / the real RTX 5080.

- [ ] Plug in the drive → within ~5 s Ollama, ComfyUI and the studio window open by themselves.
- [ ] `<drive>:\OFFLINE AI\OG-BOT\logs\` and the Hardware tab show **RTX 5080 → Docked Ultra**;
      unplug the eGPU and restart → **Portable**, no ComfyUI.
- [ ] `ollama ps` shows **100% GPU** docked and the model badge shows `14.8B · 16k ctx`.
- [ ] Phone on mobile data → open the site, sign in (D.EV) → Dashboard says
      *Connected to your drive remotely* → a chat reply streams from the laptop.
- [ ] Dev Workbench: generate a small app → tabs fill live → *Generate Batch Script* writes the files.
- [ ] Music Video Studio end to end: lyrics → storyboard → *Send to ComfyUI Queue* → scenes tick
      themselves off → `stitch_video.bat` → `final_master_music_video.mp4`.
- [ ] Airplane mode on the laptop → the installed app still opens and talks to the drive.

## 3. Build next — P1 (dev)

- [ ] **[dev] Image model download with progress in the app** (P2 now): *Get these files (1 click)* in Image Studio already saves `GET-IMAGE-MODELS.bat` (`scripts/get-comfy-models.bat`), which finds ComfyUI on the drive and curls each missing file into the right folder. Next: a drive-server endpoint so it downloads from the app with a progress bar. If the Flux schnell link asks for a Hugging Face login, switch to an ungated mirror.

- [ ] **Auto-stitch:** drive server notices all scenes rendered and runs the FFmpeg stitch itself.
- [ ] **Suno → drive:** drive server downloads the finished track as `suno_track.mp3` into the
      clips folder, so Stage D needs no manual step.
- [x] **Save straight to the drive:** Dev Workbench saves into `<drive>:\OFFLINE AI\projects\` (done).
      (sandboxed to `<drive>:\OFFLINE AI\projects\`) instead of a batch script.
- [ ] **Apply tier settings even if Ollama was already running** (tray app): offer to restart it
      with the Docked/Portable settings.
- [ ] **Health alerts:** Dashboard warning (and optional phone push) when Ollama/ComfyUI stops
      answering or the drive goes offline.
- [ ] **Stable remote address:** a named Cloudflare tunnel on an `ogbot.co.uk` subdomain instead of
      the changing `*.trycloudflare.com` quick tunnel.

## 4. Build soon — P2 (dev)

- [ ] Create studio / Image Studio route ComfyUI through the drive (works remotely too).
- [ ] Make the AI Builder quick commands real: `/scaffold`, `/export-apk` (GitHub build),
      `/git-commit` / `/git-push` (some are still demos).
- [ ] USB Sentinel bound to the drive itself (volume serial) instead of demo values.
- [ ] Model refresh controls: last update time, *Refresh now*, per-model sizes on the drive.
- [ ] Offline semantic search with `nomic-embed-text` across projects, snippets and lyrics.
- [ ] Stage C quality check: `llama3.2-vision:11b` compares each rendered keyframe with its scene.
- [ ] Usage counters fed by the drive server (every device counts, not just the browser).

## 5. Polish — P3 (dev)

- [ ] Run Prettier over the repo (213 formatting-only lint errors) and fix the 2 real ones
      (`no-useless-escape` in Workbench).
- [ ] Split CodeMirror into its own chunk (bundle size warning) while keeping it cached offline.
- [x] Fix inaccessible close icons inside Dev Workbench file tabs (PR #30; separate keyboard-operable controls).
- [ ] Windows CI job: run `test_og_drive_server.py` and PSScriptAnalyzer on the drive scripts.
- [ ] Rewrite `README.md` for OFFLINE FORGE (still describes the earlier build).
- [ ] PWA / favicon / social preview image from the OGSTREAMZ artwork.
- [ ] Remove dead demo code left from the earlier build once each tab is real.

## 6. Across your other projects

- [ ] Add the **"Powered by OG BOT"** badge to OG VAULT, OG BOT, OG LEDGER and future sites
      (each is its own repo/Lovable project: start a session on that repo and ask).

## 7. Known limits

- The offline copy lives in each browser: open the site once online on a new device.
- Quick-tunnel addresses change on every start (the drive re-registers automatically).
- Unrestricted Automation mode is for your own machines only.
- Lovable can take a minute to sync a push before it can publish.

---

## Done

- 2026-12-24 · PR #21 owner instruction: keep original studio colours only; removed alternate appearance component, toggle and CSS, retire its browser-local preference on every launch, preserve existing hardware-indicator colours, 44px wrapping Settings tabs and covered-workspace keyboard/assistive accessibility. Verified code `c466227`: 389 Vitest tests, TypeScript, production build and Chromium at 390×844, 844×390 and 1440×900; all six screenshots inspected. Publication and live verification remain separate from merge.

- 2026-12-24 · PR #19 appearance preview verified at `fb332de`: Original (default) and Signature in Settings, local persistence, machine accent preservation, responsive Settings tabs with 44px controls, and covered work area removed from keyboard and assistive navigation. TypeScript, 389 Vitest tests, production build, and isolated Chromium checks at 390×844, 844×390 and 1440×900 passed; 12 screenshots reviewed. See `docs/SIGNATURE_DESIGN.md` for release evidence. Merge and live production verification are separate.

- 2026-12-23 · Beast coder (kit 1.9.24; the owner: "optimise what u said and do the changes ... download new model when it connects"): `gpt-oss:20b`
  (4-bit mixture-of-experts, ~13 GB, fits the 16 GB card like a 14B) downloads by itself the first time beast mode is on, becomes the warm model there
  and leads code and flagship picks; qwen2.5-coder:14b stays the fallback and the Intel never gets it. Short thinking (`think: low`) with room in
  `num_predict`. Kit downloads now send the self-repair key, so a private repo keeps updating.

- 2026-12-16 · ComfyUI custom nodes on the Pocket home (kit 1.9.2): fresh newest copies from GitHub of every node the drive had, plus ComfyUI-Manager, requirements installed.

- 2026-12-16 · Pocket 4 moves itself (kit 1.9.1): fresh ComfyUI + Ollama on E:, only roster/image models copied, required missing ones downloaded, then it switches off the drive by itself.

- 2026-12-16 · Pocket 4 home (kit 1.9.0): 1-click setup option P moves the whole drive to `E:\OFFLINE FORGE\OG BOT` and runs it from there at every sign-in, docked or not; the watcher ignores the drive after that (`home.txt`).

- 2026-12-16 · Models switch on and off (kit 1.8.9): the chat model and the image models unload after 15 min unused (`idle_unload_min` in og-drive.json, 0 = never) to free RAM/VRAM, and opening Image Studio or the Build chat switches the GPU over before the first request (`/og/engine/prepare`, `prepareEngine`).

- 2026-12-16 · Slow images fixed (kit 1.8.8): ComfyUI no longer starts with `--highvram`. It pinned the text encoder on the 16 GB RTX 5080, so Z-Image/Flux couldn't fit and streamed over the dock cable every step.

- 2026-12-14 · Beast mode look: once the drive server in use reports the RTX 5080 live (docked tier), the whole app switches to a molten gold + ember theme (`html[data-beast]`, `BeastMode.tsx`), plays a short *BEAST MODE · RTX 5080 docked · verified* intro and shows a *BEAST MODE · 5080 VERIFIED* badge; it switches back when undocked. Also: when only Ollama runs here (no kit), the top bar shows an amber *This PC · update kit* instead of three red dots.

- 2026-12-14 · Beast mode when docked (kit 1.5.0): High performance power plan (Balanced again when undocked), 32k context with q8 KV cache on the RTX 5080, ComfyUI `--highvram`, Ollama restarted in the new settings when the dock changes, and *5080 BEAST* in the top bar.

- 2026-12-14 · Auto-switch back on undock (kit 1.4.2): the drive watcher sees the drive go, stops its leftover processes and starts the laptop's own AI mode (if installed with option T). The setup stops an older watcher first so the new one takes over.

- 2026-12-14 · Auto-switch on dock (kit 1.4.1): when the drive appears, the drive's launch-hub.bat stops the laptop's own AI mode (processes from `%LOCALAPPDATA%\OG-BOT\OFFLINE AI` and any Ollama not on the drive) before starting the drive's engines. Undocking stays manual (*OG BOT AI MODE*). Create's banner now talks about machines, not the drive.

- 2026-12-14 · Three setups, each on its own: the top bar, Dashboard *Machines* card and Settings → Machines show **Intel PC**, **Pocket 4** and **RTX 5080** (the Pocket's dock) separately. Kit 1.4.0 registers each computer under its own name (`register_drive` with `p_machine`, live in the database; SQL in `docs/sql/`) and re-checks the dock every minute. The AI runs on this computer first, then the docked GPU, then the Intel PC. 1-click setup option **T** installs OG BOT on a computer with no drive (Ollama + Python via winget, desktop *OG BOT AI MODE* / *AI OFF*, optional start with Windows).

- 2026-12-14 · Image Studio → *Get these files (1 click)*: `GET-IMAGE-MODELS.bat` downloads Z-Image Turbo (or everything: + SDXL + Flux schnell) into `ComfyUI\models\...` on the drive, skipping files already there.

- 2026-12-14 · Interface polish: one status pill in the top bar (internet + drive + engine; *Drive offline · fix* opens the Setup Guide), the 1-click setup button on Create, the Dashboard and Settings when the drive is missing, Create explains why it's faded, *needs GPU dock* tags on image/video ideas, Settings grouped Drive / AI models / Account & device / Workspace with engine addresses under Advanced, Setup Guide opens on Step 1 (1-click setup) then Step 2 (remote access).

- 2026-12-14 · One-click drive setup: Setup Guide → Drive kit → *Download 1-click setup* (`SETUP-OG-BOT-DRIVE.bat`, `src/lib/drive-setup.ts`) replaces downloading 7 files. It finds the drive (the one it's on, any drive with `OFFLINE AI`, or asks), writes the kit, turns on autostart and starts OG-BOT. Single files stay under *advanced*.

- [x] Drive server: hardware scan (RTX 5080 → Docked, else Portable), tier-tuned Ollama, ComfyUI only
      docked, local API on `127.0.0.1:11500`, Cloudflare tunnel + D.EV-only remote access, 14B ceiling,
      weekly roster model refresh.
- [x] Plug-in autostart (Startup watcher, no admin), drive launcher, drive kit downloads.
- [x] Works offline after one visit (service worker precache, verified with the cache cleared).
- [x] D.EV Google sign-in (AI FORGE OFFLINE) + offline code; database rows D.EV-only.
- [x] Dev Workbench (qwen2.5-coder:14b default, deepseek-r1:14b, dolphin3:8b), live preview,
      batch script export.
- [x] Chat | Split | Preview window picker for Build and Dev, on any screen size.
- [x] Navbar engine badge (online state, model, parameters, context).
- [x] Music Video Studio: 4 stages, tiers, Suno provider + status, ComfyUI auto-tick, FFmpeg script.
- [x] Earlier build restored (Dashboard, Ollama Test, Create, Connectors, Settings, …).
- [x] Rebrand: OGSTREAMZ presentz OFFLINE FORGE; OG BOT is the assistant; every site is
      "Powered by OG BOT".
- [x] Auto test → push → publish on every change; no Lovable credits used.
- [x] OG BOT self-repair: detailed error log from every device, fixes on the drive with local
      models, checked by tsc + tests, published automatically; memory file `docs/OGBOT_MEMORY.md`.
- [x] Owner controls: give OG BOT tasks, add ideas to a fix, view each change, revert any fix;
      Undo / Redo in the builder.
- [x] Dashboard tabs + health overview; Tools grouped with hints; Esc / Back navigation.
- [x] Real live hardware stats from the drive (replaced the simulated gauges).
- [x] Change history (real commits, view + undo) replaced the fake GitHub Sync.
- [x] Print 3D: photo → checked STL/3MF (kit 1.9.9), Meshy as backup.
- [x] Print 3D: H3C, colour/texture/base/name editor, describe-a-change prompt, best of 3 tries, finer detail (kit 1.9.15).
- [x] Job history on every device, jobs carry on when the studio is closed (kit 1.9.18).
- [x] Pocket's C: clean-up: caches, crash files, recycle bin by itself; Windows.old with one click (kit 1.9.19).
- [x] The RTX 5080 takes all signal analysts while it's free (kit 1.9.20 + OG BOT engine).
- [x] One-click file on the Intel's desktop to reconnect the signal engine (kit 1.9.23). Remove the code once the Intel has updated.
- [x] Chat history for every tool, on every device, with photos (kit 1.9.22).
- [x] Every built site is tested like a visitor (buttons, forms, phone) and fixed before "done".
- [ ] Check `diag.storage.cleared` once the owner has clicked the Windows.old file.
- [x] Print 3D: saved work opens without the RTX 5080, even with every computer off.
- [ ] Print 3D: first real render on the docked RTX 5080 (needs the owner's laptop), then print a known object and measure it.
