#!/usr/bin/env bash
# Tests for the voice-interview card (the page half of issue #2).
#
# Real only, per the issue: a headless Chromium with its built-in test audio
# device (the WAV it plays as the microphone), the unmodified page, the real
# worker on `wrangler dev` (real Workers runtime, local KV) and the real
# OpenAI Realtime session. The page is served through a same-origin test
# relay that forwards /session and /usage to the real worker with the
# production Origin header; the browser's WebRTC call to OpenAI is direct.
#
# Exit codes: 0 pass, 1 failure, 75 NOT RUN (worker URL, network, browser or
# OpenAI key unavailable). The root run_tests.sh keeps 75 as NOT RUN, not a
# pass. The live-session part needs OPENAI_API_KEY (the worker mints against
# the real OpenAI API) and a worker URL in voice/config.json.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
PAGE_DIR="$(pwd)"
WORKER_DIR="$(dirname "$PAGE_DIR")/worker"

if ! command -v node >/dev/null 2>&1; then
  echo "NOT RUN: node is not installed (Node.js >= 18 required)"
  exit 75
fi

if [ ! -d node_modules/playwright ]; then
  if ! npm install --no-fund --no-audit --loglevel=error; then
    echo "NOT RUN: could not install Playwright from the npm registry"
    exit 75
  fi
fi

if ! npx playwright install chromium; then
  echo "NOT RUN: could not download the Playwright Chromium browser"
  exit 75
fi

if [ ! -d "$WORKER_DIR/node_modules/wrangler" ]; then
  if ! (cd "$WORKER_DIR" && npm install --no-fund --no-audit --loglevel=error); then
    echo "NOT RUN: could not install the wrangler toolchain from the npm registry"
    exit 75
  fi
fi

exec node test/tests.mjs
