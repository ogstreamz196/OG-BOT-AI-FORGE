# Security remediation (Phase C)

Tracks the audit findings in `docs/INFRASTRUCTURE_AUDIT.md`. Each fix lists where it lives and the test that holds it.

## Kit 1.9.26 (first Phase C PR)

| Finding | Fix | Tests |
| --- | --- | --- |
| OF-001 local bypass | Requests from this computer must be addressed to `127.0.0.1`/`localhost` (blocks DNS rebinding) and, when a browser sends an Origin, come from the studio itself (`local_refusal`). The allowed websites are now only offline.ogbot.co.uk and this computer (localhost); since kit 1.9.27 no lovable.app address at all (the owner is moving away from Lovable). Desktop switches and the watcher send no Origin and still work. | `test_origins`, `test_local_requests_need_this_computer_and_this_studio` |
| OF-005 token cache | A sign-in is cached for at most 5 minutes **and** never past the token's own `exp` (1 minute if unreadable); expired entries are dropped; at most 64 entries. | `test_token_cache_respects_expiry_and_size` |
| A1 home Wi-Fi signing | Header `ts.nonce.sig`; the HMAC covers a version tag, time, a random nonce, method, path and the SHA-256 of the body. Each nonce is accepted once (kept 2 × `LAN_SKEW_S`, at most 5000). The body is read once and shared, so the AI proxy and chat uploads still work over the home door; bodies over 200 MB are refused. | `test_signed_requests_only` |
| OF-009 error privacy | `redact()` in `src/lib/error-log.ts` blanks sign-in tokens, Bearer values, keys in addresses, API-key shapes, URL logins, tunnel addresses and emails, and fields named token/password/secret/api_key/authorization/cookie, in the message, stack, extra and context, before anything is stored, read by self-repair or sent. Reports saved before are cleaned when loaded. | `src/test/error-redact.test.ts` |

**Upgrade note:** the two PCs must be on the same kit for the home Wi-Fi link (1.9.25 and 1.9.26 signatures differ). While one is still updating (up to 30 minutes), the studio uses the internet link, as it already does when the home link is down.

## Kit 1.9.30 (Phase C part 2)

| Finding | Fix | Tests |
| --- | --- | --- |
| OF-004 supply chain | `PINNED` in og-drive-server.py: cloudflared 2026.12.2, ComfyUI portable v0.50.0 (now `Comfy-Org/ComfyUI`), Ollama v0.40.25: exact release files, never "latest". Each download is checked against its SHA-256 before use (`check_download`: a checksum in `PIN_SHA256` if filled in, else the digest GitHub publishes for that exact release file); no checksum or a wrong one = deleted, not installed. Downloads land in `.part` and are only renamed after the check. Custom nodes are reinstalled at the **exact commit** already installed (`git_head`), ComfyUI-Manager at 4.7; a node whose commit can't be read is copied as it is, never fetched at its newest. The image models in `get-comfy-models.bat` are pinned to Hugging Face revisions with SHA-256 checked by `certutil` (FLUX.1-schnell: revision only, its files need a Hugging Face login to read). | `PinnedDownloadTests`, `CustomNodeTests` |
| OF-003 self-repair prompt | Website error reports go into the prompt fenced as `<<<UNTRUSTED>>>` data with an instruction to treat them only as evidence; fake end markers inside are broken. | `RepairPromptTests` |

To update a pinned version: change the tag in `PINNED` (or the revision and checksum in the .bat), raise the kit version,
and try it on one PC first. Already-installed engines and models are not re-downloaded.

## Still open

- **Local session token** for the studio (extra layer on top of the address + Origin checks): Phase C part 3, small.
- Phase G: self-repair to branch + PR only (OF-002, OF-010).
