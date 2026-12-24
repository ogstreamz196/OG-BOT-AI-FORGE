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
