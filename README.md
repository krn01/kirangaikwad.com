# kirangaikwad.com

Source for <https://kirangaikwad.com>: a single static page served by GitHub Pages from the `main` branch.

## Editing

Edit `index.html`, commit, and push to `main`. GitHub Pages publishes the change within about a minute.

The voice backend is maintained separately. This repository publishes only the static website and browser assets.

## Files

- `index.html` is the whole site: markup and styles, with no scripts or external assets.
- `favicon.svg`, `favicon-32.png` and `apple-touch-icon.png` are the "KG" icon shown in browser tabs and on phone home screens: the green square and dark letters of the nav mark.
- `CNAME` names the custom domain GitHub Pages serves.
- `.nojekyll` tells GitHub Pages to serve the files exactly as they are.

## Voice preview

`voice/config.json` contains the public production Worker URL and Turnstile site key. The operator verifies the protected preview and production Worker before publishing the page. The private backend holds the OpenAI and Turnstile secrets.

The browser suite never installs packages or downloads a browser at test time. Prepare its pinned tools before the run: use Node 24, run `npm ci --prefix page` (Playwright 1.66.0 is exact-pinned in the lockfile), and restore that Playwright Chromium revision into the prepared `PLAYWRIGHT_BROWSERS_PATH` with `page/node_modules/.bin/playwright install chromium`. Prepare the private Worker checkout at the exact commit and restore its `worker/node_modules` from that checkout's lockfile. The suite checks the prepared Playwright, Chromium, Wrangler and Worker SHA; a missing or mismatched prerequisite exits 75 with `NOT RUN`.

For local integration tests, set `VOICE_BACKEND_CHECKOUT` to that prepared private checkout and `VOICE_BACKEND_SHA` to its full 40-character commit SHA, then run `bash page/test/run_tests.sh`. The suite archives tracked Worker files from the exact checkout into an isolated test directory and uses its prepared Wrangler executable. Supply the approved test-only OpenAI key for the real audio checks.

### Protected hosted preview

The local Wrangler run is useful developer diagnostics; it does not satisfy the hosted staging gate. For hosted verification, use the existing private backend workflow `.github/workflows/worker-staging.yml` (`Deploy voice Worker to staging`). It accepts a full 40-character `worker_sha` input and runs only when dispatched from the backend repository's `main` branch. The candidate Worker commit must already exist in that private repository. The current staging-smoke fix is backend PR #3; because the workflow change is main-only, have it reviewed and merged before dispatching the workflow. After that prerequisite, an authorized operator dispatches the protected workflow with the exact candidate Worker SHA:

```sh
gh workflow run worker-staging.yml --repo krn01/kirangaikwad-backend --ref main -f worker_sha="$WORKER_SHA"
```

Set `WORKER_SHA` to the exact full commit to be paired with the frontend. If the Cloudflare account does not yet have the `kirangaikwad` Workers subdomain and the operator authorizes registration, also pass `-f register_account_subdomain=true`. Wait for the protected `staging` environment to deploy and pass its authenticated health/access smoke. This deploys only the isolated preview Worker, not production.

Prepare the exact frontend PR head and private Worker checkout before running the browser suite. Confirm the frontend checkout is the intended full SHA and that `VOICE_BACKEND_SHA` equals the full Worker SHA accepted by the staging workflow. Restore the pinned Playwright/Chromium and Wrangler tools during preparation, not during the test. The protected GitHub `staging` environment must have `CLOUDFLARE_ACCOUNT_ID`, a Worker-scoped `CLOUDFLARE_API_TOKEN`, the approved `OPENAI_API_KEY`, and a securely generated lowercase-hex 64-character `VOICE_PREVIEW_TOKEN`; the account must have its `kirangaikwad` Workers subdomain registered (or the dispatcher must explicitly enable the workflow's `register_account_subdomain` input). Securely bind the same `VOICE_PREVIEW_TOKEN` to the browser-run process and bind the approved `OPENAI_API_KEY` for real audio/session tests. Do not put either value in a file, command history, report, or evidence. The workflow installs the documented Turnstile test secret in the isolated Worker. A missing bearer or any missing/mismatched checkout/tool prerequisite must remain a named `NOT RUN` (exit 75), not a passing local result.

From the exact frontend checkout, set `FRONTEND_SHA` to the full PR head SHA, `VOICE_BACKEND_CHECKOUT` to the prepared private checkout, `VOICE_BACKEND_SHA` to the exact dispatched Worker SHA, and `VOICE_EVIDENCE_DIR` to a private evidence directory. Then run:

```sh
actual_frontend_sha="$(git rev-parse HEAD 2>/dev/null)" || {
  echo "NOT RUN: could not resolve the checked-out frontend SHA" >&2
  exit 75
}
if [ "$actual_frontend_sha" != "$FRONTEND_SHA" ]; then
  echo "NOT RUN: frontend SHA mismatch (expected $FRONTEND_SHA, found $actual_frontend_sha)" >&2
  exit 75
fi
PLAYWRIGHT_BROWSERS_PATH=/path/to/prepared/ms-playwright \
VOICE_BACKEND_CHECKOUT=/path/to/prepared/private-backend \
VOICE_BACKEND_SHA="$VOICE_BACKEND_SHA" \
VOICE_TEST_HOSTED_PREVIEW=1 \
VOICE_PREVIEW_TOKEN="$VOICE_PREVIEW_TOKEN" \
VOICE_EVIDENCE_DIR=/path/to/private-evidence \
OPENAI_API_KEY="$OPENAI_API_KEY" bash ./run_tests.sh
```

The hosted browser run exercises the real protected endpoint, consent/Turnstile, live mint, two-way audio, chronological transcript, spoken interruption/overlap, and desktop/mobile captures. Preserve its redacted result and screenshots only in the approved private evidence fixture, labelled with both exact SHAs. Never publish preview tokens, provider session IDs, or private Worker contents. If the protected staging workflow or any secure test binding is unavailable, record the precise `NOT RUN` prerequisite; local Wrangler diagnostics stay separately labelled and do not substitute for hosted evidence. Production deployment and public frontend publication are separate operator-controlled release steps.
