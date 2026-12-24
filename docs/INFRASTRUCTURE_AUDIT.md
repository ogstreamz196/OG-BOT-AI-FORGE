# OFFLINE FORGE: infrastructure audit (Phase A baseline)

Started 2026-12-24 by Claude (owner's "Master infrastructure & optimisation directive"). Branch
`claude/fervent-wright-qvd1tp`, base `origin/main` at `cb209bd` (kit 1.9.24). Phase A changes no code: it records the
baseline, checks the ChatGPT audit findings against the current source, and plans phases B–J (TODO.md).

Scope split (owner): **Claude** = infrastructure, security, AI, hardware, reliability, tests. **ChatGPT** = the visual
redesign. Claude does not restyle screens; new controls get a typed API for ChatGPT to wire up (`docs/INTERFACE_CONTRACT.md`,
written in Phase J).

## 1. Coordination check (2026-12-24)

- Open pull requests: none. Recently pushed branches `claude/beast-gpt-oss` and `claude/fervent-wright-hu9gvu`
  (2026-12-23) are fully merged into `main` (0 commits ahead). No ChatGPT branch or in-progress note was found.
- TODO.md "In progress" was empty; this audit is now listed there until its PR merges.

## 2. Baseline results (2026-12-24, sandbox, Linux; not the owner's Windows hardware)

| Check | Command | Result |
| --- | --- | --- |
| Install | `bun install --frozen-lockfile` | OK (the repo's lockfile is `bun.lock`; `npm ci` can't be used) |
| TypeScript | `npx tsc --noEmit -p .` | pass (exit 0) |
| Unit tests | `npx vitest run` | 63 files, **387 passed**, 0 failed |
| Python | `python3 -m pytest -q scripts` | **137 passed, 11 skipped** |
| Build | `NODE_OPTIONS=--max-old-space-size=6144 npx vite build` | pass |
| Lint | `npx eslint .` | 1396 problems (1368 errors, 28 warnings; 1347 auto-fixable). Non-formatting errors: 19 `no-unused-expressions`, 1 `no-useless-escape` (`src/lib/image-gen.ts:411`), 1 `rules-of-hooks` (`ImageGen.tsx:1010`, a false alarm: `useInSite` is an ordinary function, not a hook); the rest are `prettier/prettier` formatting and warnings |

Note: with an old `node_modules` (before `three` was added) tsc and `print3d-view.test.tsx` fail; a frozen install fixes
both. CI must always install frozen.

**CI today:** `.github/workflows/deploy.yml` (manual only: tsc + tests + Cloudflare deploy), `build-android.yml`,
`build-ios.yml`. Nothing runs on pull requests, Python tests never run in CI, and no workflow sets `permissions:`
(so they get the repository default). Phase A follow-up: add a PR workflow (below).

## 3. Architecture (short; the full record stays in AGENTS.md)

- **Website** (Vite + React + TanStack Router, `src/`), hosted by Lovable from `main` at offline.ogbot.co.uk; 56 modules in
  `src/lib`. Talks to the owner's machines through `src/lib/drive-link.ts` (local `127.0.0.1:11500`, home Wi-Fi, or the
  Cloudflare tunnel address each machine registers in Supabase `drive_endpoints`).
- **Drive server** `scripts/og-drive-server.py` (4444 lines, standard library only, kit 1.9.24): binds `127.0.0.1:11500`;
  proxies Ollama (11434) and ComfyUI (8188); 30 `/og/*` endpoints (status, forge, jobs, chats, gallery, projects/save,
  print, repair/*, lan/*, pair, update, identity, apps, live…); 20 background loops (dock, idle unload, beast pull, jobs,
  LAN beacon/door, online/tunnel, repair, home move, custom nodes, C: clean-up, keepers for ComfyUI and the trading apps).
  Updates itself from GitHub `main` (`check_kit_update`, every 30 min, `kit-version.json` pin + test).
- **Home Wi-Fi door** (kit 1.9.7): a second listener on the LAN, requests signed with HMAC (`lan_sign`/`lan_check`).
- **Self-repair** `scripts/og_self_repair.py` (509 lines): website errors → local models plan and patch → checks → commit
  → push branch and (by default) `main`.
- **Machines**: Intel PC (small models, "INTEL MODE"), Pocket 4 undocked ("LAPTOP MODE"), Pocket 4 + RTX 5080 ("BEAST
  MODE"). FORGE ON/OFF: `set_forge` (kit 1.9.8) + desktop switches.
- **Supabase** (project `hukxeaewihywbkstkgyf`): sign-in, `drive_endpoints`, `register_drive` RPC (`docs/sql/`). There is
  no `supabase/migrations` folder in this repo; RLS review is in Phase C.

## 4. Audit findings: checked against the current source

All ten were still present on 2026-12-24 (line numbers are today's). Status: **confirmed, not fixed** unless stated.

| ID | Sev | Where (today) | What the source shows | Phase |
| --- | --- | --- | --- | --- |
| OF-001 (**fixed 1.9.26**) | High | `og-drive-server.py` 1320–1322, 1393–1406 | `allowed()` trusts every request without Cloudflare headers. The port is bound to 127.0.0.1 (no direct LAN access), but there is no `Host` check and no Origin check for local requests, so any web page open on that PC can send side-effecting requests (CSRF with simple POSTs; full read via DNS rebinding). | C |
| OF-002 | High | `og_self_repair.py` 207, 382–385 | `push_main` defaults to **True**: a passing patch is pushed straight to `main`, which Lovable syncs. | G (gate in C) |
| OF-003 (**fixed 1.9.30**) | High | `og_self_repair.py` 136–160 | Error text, `detail` JSON, hints and source go into the prompt as plain sections, with no untrusted-data framing; the model runs with the repo's GitHub token in reach. | C/G |
| OF-004 (**fixed 1.9.30**) | High | `og-drive-server.py` 1928, 3525–3526, 4267 | cloudflared, ComfyUI and Ollama come from `releases/latest`; custom nodes from `archive/HEAD.zip`; no pinned version or checksum. (Claude added 3525/4267 in kit 1.9.1/1.9.2.) | C |
| OF-005 (**fixed 1.9.26**) | Med | `og-drive-server.py` 1325–1341 | Valid tokens are cached 300 s regardless of the token's own expiry; the cache is unbounded. | C |
| OF-006 | Med | `og-drive-server.py` 300–322 | Files are written one by one straight into the project; an error mid-save leaves a half-written project. Containment uses `realpath` + prefix check (good); no staging, checksum or backup. | D |
| OF-007 | Med | `src/lib/workspace.ts` 8–46 | Projects live in localStorage; a full quota is caught and ignored (`catch {}`), so work can be lost silently. | D |
| OF-008 | Med | `public/sw.js` 59–88 | Every navigation response, including 404/500, overwrites the cached "/" shell; every same-origin GET is cached with no size bound. | H |
| OF-009 (**fixed 1.9.26**) | Med | `src/lib/error-log.ts` 82, 173–181 | Reports keep stack traces, connector URLs and context with no redaction before storage, AI processing or upload. | C |
| OF-010 | Med | `og_self_repair.py` 380, 409, 460–472 | The branch push's exit code is ignored; `pushed_branch` is recorded as "fixed"; a revert whose push failed still marks the repair "undone"/"reverted". | G |

**More found in Phase A** (to fix in the phase shown):

- A1 (C, **fixed 1.9.26**): the LAN signature covers time, method and path, **not the body**, and a captured request can be replayed within `LAN_SKEW_S` (no nonce).
- A2 (B, **fixed in kit 1.9.25**): **FORGE OFF did not survive a restart**: `forge_is_off` deletes the flag when the computer booted after it was written. The directive requires OFF to persist.
- A3 (B, **mostly fixed in kit 1.9.25**, see `docs/FORGE_LIFECYCLE.md` for what's left): FORGE OFF frees Ollama and ComfyUI and sets the power plan to Balanced, but doesn't stop queued jobs, the self-repair loop, beast-model downloads or watchdogs explicitly, doesn't verify that memory was released, and has no STARTING/READY/BUSY/STOPPING/DEGRADED/ERROR states. It also sets "handheld" power rather than restoring the plan Forge replaced.
- A4 (A): no CI on pull requests, Python untested in CI, no `permissions:` blocks.

## 5. Plan (each phase = its own PR, checks run, handover updated)

| Phase | What | First PR (smallest useful) |
| --- | --- | --- |
| A | Baseline + this audit | this document; then a PR-check workflow (frozen install, tsc, vitest, pytest, build; `permissions: contents: read`) |
| B | FORGE ON/OFF as a state machine | persistent OFF (A2), explicit states + `/og/forge` typed status, stop jobs/repair/downloads, release check (A3) |
| C | Security | OF-001 (Host + Origin + local session token), OF-005, OF-009, A1, OF-004 (pins + checksums + staged install), OF-003 framing |
| D | Storage | OF-006 staged atomic saves + backups, OF-007 IndexedDB with migration |
| E | Orchestration | one model-fit check used by router, by-name and auto-select (`src/lib/orchestrator.ts`); queue limits |
| F | Local-first | escalation package + owner approval before any paid AI; usage counters (measured vs estimated) |
| G | Self-repair 2.0 | branch + PR only, `push_main` off by default, checked git exits, real lifecycle states (OF-002/010) |
| H | Network/offline | service worker (OF-008), adaptive polling, stale-machine detection |
| I | Refactor | split og-drive-server.py into modules gradually, endpoints unchanged |
| J | Contracts + regression | `docs/INTERFACE_CONTRACT.md` for ChatGPT, simulated hardware tests, owner's Windows checklist |

Nothing here is verified on the owner's hardware yet. Every kit change still reaches the PCs through self-update, so each
phase PR is merged only after its checks pass, and anything that changes the PCs' behaviour is listed for the owner first.
