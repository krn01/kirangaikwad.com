# kirangaikwad.com — agent guidance

Kiran Gaikwad's personal website: one static page served by GitHub Pages at https://kirangaikwad.com (CNAME at the root, `.nojekyll`, no build step). Files: `index.html`, icons, `CNAME`, `README.md`; `worker/` for the voice-interview backend (see the voice issues); `voice/` for the persona facts the voice assistant may use and the public `voice/config.json` the page reads (worker URL, Turnstile site key, model, voice — display configuration only, never secrets).

## Rules
- The page is static: no build step, no dependencies for `index.html`. Server code is allowed only under `worker/` (a Cloudflare Worker deployed by GitHub Actions); secrets live only in Cloudflare and GitHub Actions secrets, never in files. The page calls the worker over HTTPS.
- Keep the page self-contained: no external scripts without a decision recorded in this file; fonts and images local or from a named provider.
- **Decision (2026-12-13, issue #2):** the voice-interview card loads exactly one external script: Cloudflare Turnstile (`https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit`), loaded only when the "Interview me" flow is started. It is the only way a static page can pass a Turnstile token to the worker's `POST /session`; the widget is rendered programmatically with the site key from `voice/config.json`, never a production key in the markup, and the page degrades to the mailto link if the script does not load. No other external scripts are allowed without a decision recorded here.
- Accessibility and performance are part of done: semantic HTML, alt text, no layout shift.
- Public repository: anyone can read the source and the history. Nothing private or personal beyond what the page already shows.

## Tests and evidence
Every issue names the check that proves it is done. `./run_tests.sh` validates the HTML (doctype, balanced tags, every local link and asset exists, no insecure or unlisted external references, CNAME), runs the worker suite when `worker/` exists, and runs the page suite (`page/test/`, Playwright against a real Chromium and the real worker via a same-origin test relay) when `page/` exists. The page suite runs its checks in phases — no-worker degradation, the worker's 429 path, then the live session (real WebRTC to OpenAI, which needs `OPENAI_API_KEY`; the deployed worker URL is not required, the test starts its own worker) — and reports NOT RUN only for the parts that cannot exist. Run it before opening the PR and quote the command and its last lines in the PR; for a visual change, also quote how you checked the rendered page (a real browser, not a description). No mocks, fakes or stubs of anything the page talks to. A suite that cannot run (missing toolchain, network, worker or keys) prints `NOT RUN: <reason>` and exits 75; `run_tests.sh` keeps that as NOT RUN, never as a pass.

## Factory issue readiness
> Operator-approved policy: no readiness-checker workflow is required. Triage may apply `ready-for-dev` when its decision is ready, requirements and observable/testable success criteria are clear, and no unresolved questions or scope decisions remain; withhold or remove it while decisions are pending. Continue normal priority labeling. This does not bypass review or merge gates.

Not ready for development: content decisions that only the site owner can make (wording about the owner, which projects to show), design direction without a reference, and anything needing a backend until its repository exists.
