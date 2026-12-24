# Studio appearance handover

Updated 2026-12-24. PR #19 (`feature/forge-appearance-synced`) replaces draft #15 after merge. Integration branch: `main`, including kit 1.9.27.

## Superseded appearance preview (historical)

The reversible appearance preview was verified and released in PR #19. The owner subsequently asked to keep original studio colours only and remove the preview toggle. See the current work below; this section records historical verification.

- Visual scope: `src/components/studio/SignatureDesign.tsx`, `src/components/studio/signature-design.css` and the appearance integration in `src/routes/index.tsx`. Both appearances get wrapping Settings tabs and 44px appearance/tab controls.
- Accessibility: an open screen overlay makes the covered workspace inert and aria-hidden while leaving the studio header usable. Browser checks confirm covered controls cannot take focus.
- Infrastructure changes remain separate. Main's kit 1.9.27 restrictions on drive origins are preserved; no hardware controls were triggered.

## Verification evidence

Code revision `fb332de5ee9bc8c4ac45cbd74bd9c15f21f78990`, synced with `1f3d42ea3e41f74184351b7485862c365929cd25`. Frozen dependency install, TypeScript, 389 Vitest tests across 64 files and production build pass. Both [PR run](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51482863635) and [push run](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51482855413) completed successfully.

[Browser screenshots and results](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51482855413/artifacts/17725328562): all three viewport cases pass (390×844, 844×390, 1440×900). Twelve images from home and Settings in both appearances inspected; Settings wraps on portrait and remains usable in landscape/desktop. Browser checks cover keyboard switching, preference persistence on reload, simulated machine accent tokens, Tools search, Create/Build navigation, horizontal document and header overlap, covered controls and broken local assets (0), uncaught browser exceptions (0). No live accounts or physical hardware tested; external browser requests and service workers are blocked for safety. CI artifact retention is seven days.

Historical browser verification was in `.github/workflows/signature-verify.yml` and `tests/browser/verify-signature.mjs`; PR #21 keeps that workflow and replaces the check script with `tests/browser/verify-appearance.mjs` to enforce the original-only design. Approved stable visual regression baseline comparisons are a follow-up; the current screenshots are reviewed evidence, not a pixel-comparison gate. Branch-protection administration is not available to the current integration.

## Owner's current instruction (PR #21)

Keep the original studio colours with no alternate appearance toggle. Retire the previous browser-local preference without changing any unrelated settings. The original hardware-indicator colours (Intel, laptop, docked) remain unchanged. Keep the 44px wrapping Settings tabs and the covered-workspace accessibility repair from PR #19. The changes are confined to the studio route, Settings tab styling, retirement of the unused preview component and CSS, and verification. No kit, authentication, hardware or engine behaviour is changed.

The browser workflow checks a simulated returning browser with a stale preview preference, both initial entry and reload, no toggle, original tokens, the existing four responsive Settings tabs, simulated hardware accents, navigation and covered controls. Browser traffic remains isolated. The exact code revision `c46622744849e639be83cffa337927aea44ba038` (based on main `70c14b7208d77c21f909047f4bffb3964d562ca2`) passed TypeScript, 389 Vitest tests, production build, and browser verification at 390×844, 844×390 and 1440×900 in both [PR CI](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51485532788) and [push CI](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51485525094). All six [screenshots and results](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51485525094/artifacts/17726168172) were inspected; the original indigo styling is present, the theme control is absent, the Settings tabs wrap without clipping on portrait, and the tested pages have no local asset failures or uncaught exceptions. No real accounts, hardware activation, or paid generation tested. The earlier reversible preview is superseded by this owner's instruction.

## Release and next work

PR #21 merge, Lovable sync and publication at https://offline.ogbot.co.uk require separately verified outcomes. Existing Cloudflare migration is outside this change; no DNS or deployment infrastructure changes. No physical hardware or paid generation calls were made.

Next: stable screenshot baselines, then Create, Build, Dev, dashboard, hardware and creative tools after agreed interface contracts. Preserve branding, permissions and export attribution.
