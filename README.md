# kirangaikwad.com

Source for <https://kirangaikwad.com>: a single static page served by GitHub Pages from the `main` branch.

## Editing

Edit `index.html`, commit, and push to `main`. GitHub Pages publishes the change within about a minute.

## Files

- `index.html` is the whole site: markup, styles and the voice-interview card's behaviour, with no build step. The one external script it loads is Cloudflare Turnstile (see the decision in `AGENTS.md`); it loads only when the visitor starts an interview.
- `voice/config.json` is the public configuration of the voice interview (worker URL, Turnstile site key, model, voice). The worker URL and site key stay empty until a production Worker and Turnstile widget are configured; without them, the card offers its email fallback. `voice/instructions.md` is the persona the worker bakes into sessions.
- `worker/` is the voice-interview backend (Cloudflare Worker; see `worker/README.md`).
- `page/test/` is the Playwright suite for the voice-interview card (real browser, real worker, real OpenAI session); it runs from `./run_tests.sh` and starts its own worker. The checked-in screenshots in `page/test/evidence/` show the real desktop and mobile run.
- `favicon.svg`, `favicon-32.png` and `apple-touch-icon.png` are the "KG" icon shown in browser tabs and on phone home screens: the green square and dark letters of the nav mark.
- `CNAME` names the custom domain GitHub Pages serves.
- `.nojekyll` tells GitHub Pages to serve the files exactly as they are.
