#!/usr/bin/env bash
# Tests for the voice-interview worker. Real runtime only: the worker runs on
# `wrangler dev` (real Workers runtime with local KV) and is called over HTTP;
# Turnstile is verified against Cloudflare's real endpoint with the documented
# test keys, and the session mint hits the real OpenAI API.
#
# Exit codes: 0 pass, 1 failure, 75 NOT RUN (toolchain, network or keys
# unavailable). The root run_tests.sh propagates 75 as NOT RUN, not as a pass.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
WORKER_DIR="$(pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "NOT RUN: node is not installed (Node.js >= 18 required)"
  exit 75
fi

if [ ! -d node_modules/wrangler ]; then
  if ! npm install --no-fund --no-audit --loglevel=error; then
    echo "NOT RUN: could not install the wrangler toolchain from the npm registry"
    exit 75
  fi
fi

WRANGLER_BIN="node_modules/.bin/wrangler"
if [ ! -x "$WRANGLER_BIN" ]; then
  echo "NOT RUN: the wrangler binary is missing after npm install"
  exit 75
fi

# The build reads the persona instructions from voice/instructions.md, which is
# operator-supplied. Tests build against their own file instead (issue: "tests
# may build against a test-owned instructions file").
export INSTRUCTIONS_FILE="$WORKER_DIR/test/instructions.md"

# The build step must fail loudly when the persona instructions are missing.
if (cd "$WORKER_DIR" && INSTRUCTIONS_FILE="$WORKER_DIR/test/missing-instructions.md" node scripts/build.js) >/tmp/kiran-build-$$ 2>&1; then
  echo "FAIL: build succeeded although $WORKER_DIR/test/missing-instructions.md does not exist"
  cat /tmp/kiran-build-$$
  rm -f /tmp/kiran-build-$$
  exit 1
fi
if ! grep -q "missing-instructions.md" /tmp/kiran-build-$$; then
  echo "FAIL: build error does not name the missing instructions file:"
  cat /tmp/kiran-build-$$
  rm -f /tmp/kiran-build-$$
  exit 1
fi
rm -f /tmp/kiran-build-$$

if ! node scripts/build.js; then
  echo "FAIL: build with the test-owned instructions file failed"
  exit 1
fi

export OPENAI_API_KEY="${OPENAI_API_KEY:-}"
exec node test/tests.mjs
