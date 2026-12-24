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

## Still open (next Phase C PR)

- **OF-004 supply chain**: pin ComfyUI, Ollama and cloudflared to versions with SHA-256 checks and staged install; custom nodes to commits. Needs the owner's OK because it changes what the PCs download.
- **OF-003 self-repair prompt**: frame errors as untrusted data, keep the GitHub token out of the model's reach (with Phase G).
- **Local session token** for the studio (defence in depth beyond the Origin check).
