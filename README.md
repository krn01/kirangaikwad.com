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

`voice/config.json` keeps `worker_url` empty and the Turnstile site key unset until the operator completes the protected preview and controlled production cutover. There is no runtime voice switch. For local integration tests, set `VOICE_BACKEND_CHECKOUT` to a prepared checkout of the private backend and run `bash page/test/run_tests.sh`. The suite copies tracked Worker files into an isolated test directory. Supply a test-only OpenAI key for the real audio checks.
