# OG BOT task reliability

The owner, 2026-12-24: "Lets get my offline forge doing some task too while its running. Only give it task u know it can
handle and also verify the outcome so we know the reliability for next time."

How it works (kit 1.9.34): open an issue in this repo, labelled `ogbot-task`, from the owner's account. Put the file it
may change on a line `File: src/...` (only `src/**/*.ts|tsx|css`, max 300 changed lines). Every 10 minutes the drive's
self-repair picks it up, the local models (deepseek-r1:14b plans, qwen2.5-coder:14b codes) make the change, tsc + tests
run on the drive, and the result goes to branch `ogbot/autofix-gh-<issue>` (never main) with a comment on the issue.
A reviewer (Claude) then reads the diff, runs the checks again, adds a test of the outcome, and merges or rejects it.
Record every task below so the next tasks fit what OG BOT really manages.

| Date | Issue | Task (size) | OG BOT result | Time | Verified outcome | Merged |
|---|---|---|---|---|---|---|
| 2026-12-24 | #36 | `usageLine` helper in `src/lib/planner.ts` (small) | Not picked up | — | Not run: neither PC has the self-repair GitHub key (`diag.update_key` false on both at kit 1.9.38), and `ensure_clone` stops with "needs a GitHub token" | No |
| 2026-12-24 | #37 | `sent_to` in `queueLine`, `src/lib/print3d.ts` (one line, 27 KB file) | Not picked up | — | Same: no GitHub key on either PC | No |

**Blocked (checked 2026-12-24 14:45 UTC):** OG BOT needs the self-repair key before it can do any task. Since kit 1.9.39: Settings → Machines → OG BOT self-repair key (was: Setup Guide →
Remote access → self-repair key, then re-download og-drive.json onto the drive. Until then both tasks stay open and untried.
