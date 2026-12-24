# Deployment and rollback

## Website (offline.ogbot.co.uk), since 2026-12-24

- **Host:** Cloudflare Worker `ogstreamz196-og-bot-ai-forge` (account `e7548b9cfc59c9791ad6bfbbc676961c`), attached to
  offline.ogbot.co.uk as a Workers custom domain (Cloudflare manages its DNS record). Test address:
  `ogstreamz196-og-bot-ai-forge.ogstreamz196.workers.dev`.
- **Deploy:** every push to `main` runs `.github/workflows/deploy.yml`: frozen `bun install`, `tsc`, `bun run test`, the
  Python tests, `bun run build`, `wrangler deploy` (GitHub secret `CLOUDFLARE_API_TOKEN`). Any failed check stops the deploy.
  A deploy is never cancelled halfway. It can also be started by hand (workflow_dispatch).
- **Check a deploy:** Cloudflare API `GET /accounts/<id>/workers/scripts/<worker>/deployments` (newest `created_on`), then
  load the site and a few `/assets/*.js` files.
- **Claude sessions can't run `wrangler deploy` themselves**: the session proxy replaces the upload pass Cloudflare uses for
  site files (401 on `/workers/assets/upload`). Deploy by merging into `main`.

## Rollback

1. **Bad build:** Cloudflare dashboard → Workers → `ogstreamz196-og-bot-ai-forge` → Deployments → roll back to the previous
   version (or API `POST /accounts/<id>/workers/scripts/<worker>/deployments` with the older version id at 100%). Then
   revert the commit on `main` so the next deploy doesn't bring it back.
2. **Back to Lovable (emergency only):** delete the Workers custom domain for offline.ogbot.co.uk, then add DNS
   `A offline → 185.158.133.1`, DNS only (not proxied), TTL 3600 (the record removed on 2026-12-24). The
   `_lovable.offline` TXT record is still there, so Lovable can verify the domain again. Publish in Lovable (no credits).

## The drive kit (the PCs)

Unchanged: the PCs fetch the kit files from GitHub `main` every 30 minutes when `scripts/kit-version.json` rises. Merging
into `main` is therefore also an install on the owner's PCs; a bad kit is rolled back by reverting on `main` and raising
the version again.
