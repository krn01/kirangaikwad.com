# voice-interview Worker

Backend for the voice interview on <https://kirangaikwad.com>. The page's
widget talks to this Cloudflare Worker over HTTPS; the browser never sees the
OpenAI API key.

`POST /session` verifies the visitor's Cloudflare Turnstile token
server-side, checks the two minute caps in Workers KV, then mints an
ephemeral OpenAI Realtime client secret (`POST
https://api.openai.com/v1/realtime/client_secrets`, expiring in 10 minutes)
configured with `REALTIME_MODEL`, `REALTIME_VOICE` and the persona
instructions from `voice/instructions.md` (baked in at build time).

`POST /usage` is how the page reports a session's elapsed minutes (at the
end and roughly every minute); the reported minutes are added to both
counters.

## Endpoints

### `POST /session`

Request: `{"token": "<turnstile token>"}` from the page.

- **200** — Turnstile passed and both caps have minutes left.
  ```json
  {
    "client_secret": "ek_…",
    "expires_at": 1797054732,
    "session": { "type": "realtime", "model": "…", "instructions": "…", "audio": { "output": { "voice": "…" } }, "…": "… the effective OpenAI session" },
    "minute_limit": 10,
    "minutes_remaining": 290,
    "minutes_remaining_today": 10
  }
  ```
  `minute_limit` is at most 10 conversation minutes (the smaller of the
  10-minute session limit, the monthly minutes left and the daily minutes
  left); the page enforces the hang-up at that limit.
- **403** — the Turnstile check did not pass (bad or missing token). No
  client secret is returned and no session is minted.
- **429** — a cap is reached. Plain message the page shows:
  - daily: `Today's voice interview limit (10 minutes) has been reached. Please come back tomorrow.` (10 minutes per IP per UTC day)
  - monthly: `The voice interview is at its monthly limit and will be back next month.` (the month's reported minutes reached `MONTHLY_MINUTE_BUDGET`; applies to every IP)
- **502** — OpenAI could not be reached or rejected the mint.
  `Could not start a voice session right now. Please try again.`

### `POST /usage`

Request: `{"minutes": <elapsed minutes, non-negative whole number>}`.

- **200** — minutes added to the per-IP daily and the monthly counter.
  Response reports `minutes_used_today`, `minutes_remaining_today` and
  `minutes_remaining` (monthly).
- **400** — `minutes` missing, not a number, fractional or negative. The
  request is rejected and nothing is counted.

CORS: requests and preflights from `Origin: https://kirangaikwad.com`
receive `Access-Control-Allow-Origin: https://kirangaikwad.com`; any other
origin gets no allow-origin header.

## Limits

| Limit | Value | Counted in KV as |
| --- | --- | --- |
| Per-visitor daily cap | 10 conversation minutes per IP per UTC day | `day:YYYY-MM-DD:<ip>` |
| Monthly budget | `MONTHLY_MINUTE_BUDGET` (default 300) minutes per UTC calendar month | `month:YYYY-MM` |
| Per-session limit | at most 10 minutes, returned as `minute_limit` | — (the page hangs up) |
| Client-secret lifetime | 10 minutes (`expires_after.seconds = 600`) | — (OpenAI) |

The per-IP identity is the visitor's IP from the `CF-Connecting-IP` header,
which Cloudflare's edge sets authoritatively (overwriting any value a client
sends, so it is not spoofable in production). `request.cf` carries no `clientIp`
field in the bundled `@cloudflare/workers-types`, so the header is the
supported source.

Minutes are counted from what the page reports via `/usage`; the worker
never records audio or transcripts and reserves nothing at mint time.

## Logging

One line per minted session: the UTC time, an IP prefix (the IPv4 /24, not
the full address) and the monthly minutes remaining. A failed Turnstile
check, a 429 or a failed mint produces no `session minted` line. No audio,
transcripts, client secrets or API keys are ever logged.

## Configuration

`wrangler.toml` holds the non-secret configuration and the KV binding:

| Variable | Default | Meaning |
| --- | --- | --- |
| `REALTIME_MODEL` | `gpt-realtime-1.5` | OpenAI Realtime model for the session |
| `REALTIME_VOICE` | `alloy` | Voice of the response audio |
| `MONTHLY_MINUTE_BUDGET` | `300` | Monthly budget in conversation minutes |
| `[[kv_namespaces]] USAGE` | — | KV namespace for the two counters (id filled in by the operator) |

Secrets are set as **Cloudflare Worker secrets** (`wrangler secret put`),
never in files:

- `OPENAI_API_KEY` — OpenAI API key with Realtime access
- `TURNSTILE_SECRET` — the Turnstile secret key for the page's widget

`voice/instructions.md` (repository root's `voice/` directory) is the
persona text. It is read at build time; if it is missing or empty the build
fails with an error naming the file, so sessions are never minted with
empty or invented instructions. The operator supplies its contents.

## Tests

`./run_tests.sh` (repository root) runs the HTML checks and, when `worker/`
exists, the worker suite under `worker/test/`: the worker runs on
`wrangler dev` (real Workers runtime, local KV) and is called over HTTP.
Turnstile is verified against Cloudflare's real endpoint with the
documented always-pass / always-fail test keys; the caps are driven past
their limits through `/usage`; the mint is tested against the real OpenAI
API. With no `OPENAI_API_KEY` (or no network / no Node) the suite prints
`NOT RUN: <reason>` and exits 75, which `run_tests.sh` reports as NOT RUN,
not as a pass.

## Operator steps

1. **KV namespace.** Create a Workers KV namespace and put its id into
   `worker/wrangler.toml` (replacing `FILL_IN_KV_NAMESPACE_ID`):
   ```bash
   cd worker
   npx wrangler kv namespace create USAGE
   # then set the returned id in wrangler.toml under [[kv_namespaces]]
   ```
2. **Persona.** Write the persona text into `voice/instructions.md`
   (from the public resume and LinkedIn profile). The build refuses to
   run without it.
3. **Worker secrets** (Cloudflare):
   ```bash
   cd worker
   npx wrangler secret put OPENAI_API_KEY
   npx wrangler secret put TURNSTILE_SECRET
   ```
4. **GitHub environment `production`.** In the repository settings, create
   an environment named `production` restricted to the `main` branch, and
   add its secrets: `CLOUDFLARE_API_TOKEN` (an API token with Workers
   account access) and `CLOUDFLARE_ACCOUNT_ID`. The deploy workflow reads
   them from that environment, so a pull-request branch can never see them.
   Optionally add a required reviewer to the environment.
5. **First deployment.** Merge the change to `main` (or deploy once by
   hand: `cd worker && npx wrangler deploy`). The push to `main` with
   `worker/**` changed triggers `.github/workflows/worker-deploy.yml`,
   which builds and deploys with Wrangler in the `production` environment.
6. **Wire up the page.** Record the deployed worker URL
   (`https://voice-interview.<subdomain>.workers.dev`) in
   `voice/config.json` for the page's widget (separate issue).
