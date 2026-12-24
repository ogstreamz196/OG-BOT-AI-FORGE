# Signature design handover

Updated 2026-12-24. PR #19 (`feature/forge-appearance-synced`) replaces draft #15 after merge. Integration branch: `main`, including kit 1.9.27.

## Verified appearance foundation

Original remains default. Settings → Studio appearance selects a browser-local preference. The distinctive Signature surfaces are opt-in; no AI engines, account permissions, paid services or gaming mode are changed. Intel, laptop and docked machine accent tokens remain intact.

- Visual scope: `src/components/studio/SignatureDesign.tsx`, `src/components/studio/signature-design.css` and the appearance integration in `src/routes/index.tsx`. Both appearances get wrapping Settings tabs and 44px appearance/tab controls.
- Accessibility: an open screen overlay makes the covered workspace inert and aria-hidden while leaving the studio header usable. Browser checks confirm covered controls cannot take focus.
- Infrastructure changes remain separate. Main's kit 1.9.27 restrictions on drive origins are preserved; no hardware controls were triggered.

## Verification evidence

Code revision `fb332de5ee9bc8c4ac45cbd74bd9c15f21f78990`, synced with `1f3d42ea3e41f74184351b7485862c365929cd25`. Frozen dependency install, TypeScript, 389 Vitest tests across 64 files and production build pass. Both [PR run](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51482863635) and [push run](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51482855413) completed successfully.

[Browser screenshots and results](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51482855413/artifacts/17725328562): all three viewport cases pass (390×844, 844×390, 1440×900). Twelve images from home and Settings in both appearances inspected; Settings wraps on portrait and remains usable in landscape/desktop. Browser checks cover keyboard switching, preference persistence on reload, simulated machine accent tokens, Tools search, Create/Build navigation, horizontal document and header overlap, covered controls and broken local assets (0), uncaught browser exceptions (0). No live accounts or physical hardware tested; external browser requests and service workers are blocked for safety. CI artifact retention is seven days.

Permanent browser verification is in `.github/workflows/signature-verify.yml` and `tests/browser/verify-signature.mjs`. Approved stable visual regression baseline comparisons are a follow-up; the current screenshots are reviewed evidence, not a pixel-comparison gate. Branch-protection administration is not available to the current integration.

## Release and next work

Merge, Lovable sync and publication at https://offline.ogbot.co.uk require separately verified outcomes. Existing Cloudflare migration is outside this change; no DNS or deployment infrastructure changes. No physical hardware or paid generation calls were made.

Next: stable screenshot baselines, then Create, Build, Dev, dashboard, hardware and creative tools after agreed interface contracts. Preserve branding, permissions and export attribution.
