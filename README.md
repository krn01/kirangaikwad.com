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

`voice/config.json` keeps `worker_url` empty and the Turnstile site key unset until the operator completes the protected preview and controlled production cutover. There is no runtime voice switch.

The browser suite never installs packages or downloads a browser at test time. Prepare its pinned tools before the run: use Node 24, run `npm ci --prefix page` (Playwright 1.66.0 is exact-pinned in the lockfile), and restore that Playwright Chromium revision into the prepared `PLAYWRIGHT_BROWSERS_PATH` with `page/node_modules/.bin/playwright install chromium`. Prepare the private Worker checkout at the exact commit and restore its `worker/node_modules` from that checkout's lockfile. The suite checks the prepared Playwright, Chromium, Wrangler and Worker SHA; a missing or mismatched prerequisite exits 75 with `NOT RUN`.

For local integration tests, set `VOICE_BACKEND_CHECKOUT` to that prepared private checkout and `VOICE_BACKEND_SHA` to its full 40-character commit SHA, then run `bash page/test/run_tests.sh`. The suite archives tracked Worker files from the exact checkout into an isolated test directory and uses its prepared Wrangler executable. Supply the approved test-only OpenAI key for the real audio checks.
