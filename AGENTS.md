# kirangaikwad.com — agent guidance

Kiran Gaikwad's personal website: one static page served by GitHub Pages at https://kirangaikwad.com (CNAME at the root, `.nojekyll`, no build step). Files: `index.html`, icons, `CNAME`, `README.md`; `worker/` for the voice-interview backend (see the voice issues); `voice/` for the persona facts the voice assistant may use.

## Rules
- The page is static: no build step, no dependencies for `index.html`. Server code is allowed only under `worker/` (a Cloudflare Worker deployed by GitHub Actions); secrets live only in Cloudflare and GitHub Actions secrets, never in files. The page calls the worker over HTTPS.
- Keep the page self-contained: no external scripts without a decision recorded in this file; fonts and images local or from a named provider.
- Accessibility and performance are part of done: semantic HTML, alt text, no layout shift.
- Public repository: anyone can read the source and the history. Nothing private or personal beyond what the page already shows.

## Tests and evidence
Every issue names the check that proves it is done. `./run_tests.sh` validates the HTML (doctype, balanced tags, every local link and asset exists, no insecure or unlisted external references, CNAME). Run it before opening the PR and quote the command and its last lines in the PR; for a visual change, also quote how you checked the rendered page (a real browser, not a description). No mocks, fakes or stubs of anything the page talks to.

## Factory issue readiness
> Operator-approved policy: no readiness-checker workflow is required. Triage may apply `ready-for-dev` when its decision is ready, requirements and observable/testable success criteria are clear, and no unresolved questions or scope decisions remain; withhold or remove it while decisions are pending. Continue normal priority labeling. This does not bypass review or merge gates.

Not ready for development: content decisions that only the site owner can make (wording about the owner, which projects to show), design direction without a reference, and anything needing a backend until its repository exists.
