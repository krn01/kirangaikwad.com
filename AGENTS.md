# kirangaikwad.com — agent guidance

Kiran Gaikwad's personal website: one static page served by GitHub Pages at https://kirangaikwad.com (CNAME at the root, `.nojekyll`, no build step). Files: `index.html`, icons, `CNAME`, `README.md`.

## Rules
- Static only: no build step, no dependencies, no server code in this repository. Anything that needs a backend or a secret (an API key, a token) lives in a separate repository and is called from here over HTTPS; never put a secret in client code.
- Keep the page self-contained: no external scripts without a decision recorded in this file; fonts and images local or from a named provider.
- Accessibility and performance are part of done: semantic HTML, alt text, no layout shift.
- Public repository: anyone can read the source and the history. Nothing private or personal beyond what the page already shows.

## Tests and evidence
Every issue names the check that proves it is done. `./run_tests.sh` validates the HTML (doctype, balanced tags, every local link and asset exists, no insecure or unlisted external references, CNAME). Run it before opening the PR and quote the command and its last lines in the PR; for a visual change, also quote how you checked the rendered page (a real browser, not a description). No mocks, fakes or stubs of anything the page talks to.

## Factory issue readiness
> Operator-approved policy: no readiness-checker workflow is required. Triage may apply `ready-for-dev` when its decision is ready, requirements and observable/testable success criteria are clear, and no unresolved questions or scope decisions remain; withhold or remove it while decisions are pending. Continue normal priority labeling. This does not bypass review or merge gates.

Not ready for development: content decisions that only the site owner can make (wording about the owner, which projects to show), design direction without a reference, and anything needing a backend until its repository exists.
