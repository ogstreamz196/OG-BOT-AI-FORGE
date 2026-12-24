# Signature design handover

Updated 2026-12-24. PR #19, branch `feature/forge-appearance-synced`, supersedes draft #15 only after verification.

Visual work owns `src/components/studio/SignatureDesign.tsx`, `src/components/studio/signature-design.css`, the appearance-only integration in `src/routes/index.tsx`, and the Signature browser verification workflow. Infrastructure remains separate. The branch now includes main's kit 1.9.27 update restricting drive origins to the production site and localhost. Do not undo this restriction or trigger hardware actions.

Original remains default. Settings → Studio appearance selects a browser-local preference. No AI engines, paid services, account permissions or gaming mode are changed. Keep Intel, laptop and docked machine accent tokens intact.

Current checks: prior branch SHA `24ffe92c59a03d62e8be8a15cd38adc224f17c42` passed TypeScript, Vitest and build ([CI](https://github.com/ogstreamz196/OG-BOT-AI-FORGE/actions/runs/51480077292)); those results do not verify the newly integrated main. Permanent isolated Chromium verification is now configured for mobile portrait, landscape and desktop, both appearances, keyboard switching and persistence, CSS-only simulated machine accents, navigation, overflows, overlapping header controls, broken assets and exceptions. The workflow blocks all external requests and uploads screenshots/results; it never contacts machines or live APIs. First real browser run reached all six appearance/home/settings combinations at three viewports and captured 12 screenshots. Inspection found a covered workspace control remained accessible behind the Tools overlay and narrow Settings tabs clipped their final label. This revision makes the covered work area inert while the overlay is open and wraps Settings tabs with 44px targets. Full current verification is pending. No real hardware testing performed. Do not merge or publish until current checks and screenshot inspection pass.

Next: Create, Build, Dev, dashboard, hardware and creative tools after agreed interface contracts. Preserve branding, permissions and export attribution.
