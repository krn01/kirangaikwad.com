#!/usr/bin/env bash
# Run the real browser/Worker/OpenAI suite with tools prepared before test time.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
PAGE_DIR="$(pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "NOT RUN: prepared Node.js runtime is missing"
  exit 75
fi
if ! command -v git >/dev/null 2>&1 || ! command -v tar >/dev/null 2>&1; then
  echo "NOT RUN: prepared git and tar tools are required to archive the private Worker"
  exit 75
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "NOT RUN: prepared Python 3 runtime is missing for scratch cleanup"
  exit 75
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "NOT RUN: prepared ffmpeg is missing for synthetic microphone audio"
  exit 75
fi
ffmpeg_filters="$(ffmpeg -filters 2>/dev/null)" || {
  echo "NOT RUN: prepared ffmpeg cannot list its filters"
  exit 75
}
if ! printf '%s\n' "$ffmpeg_filters" | grep -q '[[:space:]]flite[[:space:]]'; then
  echo "NOT RUN: prepared ffmpeg lacks the flite voice filter for synthetic microphone audio"
  exit 75
fi
if ! command -v openssl >/dev/null 2>&1; then
  echo "NOT RUN: prepared openssl is missing for the local test certificate"
  exit 75
fi
if [ ! -d node_modules/playwright ]; then
  echo "NOT RUN: prepared Playwright package is missing from page/node_modules"
  exit 75
fi
if ! node --input-type=module <<'NODE'
import { readFileSync, existsSync, accessSync, constants } from "node:fs";
import { chromium } from "playwright";
const packageJson = JSON.parse(readFileSync("package.json", "utf8"));
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const expected = lock.packages?.["node_modules/playwright"]?.version;
const declared = packageJson.devDependencies?.playwright;
let actual;
try { actual = JSON.parse(readFileSync("node_modules/playwright/package.json", "utf8")).version; }
catch {
  console.error("NOT RUN: prepared Playwright package cannot be read");
  process.exit(75);
}
if (!expected || declared !== expected || actual !== expected) {
  console.error("NOT RUN: prepared Playwright version does not match the exact package and lockfile pin");
  process.exit(75);
}
const executable = chromium.executablePath();
if (!existsSync(executable)) {
  console.error(`NOT RUN: prepared Chromium for Playwright ${expected} is missing`);
  process.exit(75);
}
try { accessSync(executable, constants.X_OK); }
catch {
  console.error(`NOT RUN: prepared Chromium for Playwright ${expected} is not executable`);
  process.exit(75);
}
console.log(`Prepared Playwright ${expected} and its pinned Chromium are available.`);
NODE
then
  exit 75
fi

if [ -z "${VOICE_BACKEND_CHECKOUT:-}" ] || ! git -C "$VOICE_BACKEND_CHECKOUT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "NOT RUN: set VOICE_BACKEND_CHECKOUT to a prepared private backend checkout"
  exit 75
fi
if [[ ! "${VOICE_BACKEND_SHA:-}" =~ ^[a-f0-9]{40}$ ]]; then
  echo "NOT RUN: set VOICE_BACKEND_SHA to the full prepared Worker commit SHA"
  exit 75
fi
backend_sha="$(git -C "$VOICE_BACKEND_CHECKOUT" rev-parse HEAD)"
if [ "$backend_sha" != "$VOICE_BACKEND_SHA" ]; then
  echo "NOT RUN: prepared private backend SHA mismatch (expected $VOICE_BACKEND_SHA, found $backend_sha)"
  exit 75
fi
frontend_sha="$(git -C "$PAGE_DIR" rev-parse HEAD)"
printf 'Paired revisions: frontend %s, Worker %s\n' "$frontend_sha" "$backend_sha"
if [ ! -x "$VOICE_BACKEND_CHECKOUT/worker/node_modules/.bin/wrangler" ]; then
  echo "NOT RUN: prepared Wrangler executable is missing from the private backend checkout"
  exit 75
fi
if ! node - "$VOICE_BACKEND_CHECKOUT/worker" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const workerDir = process.argv[2];
let lock;
let actual;
try {
  lock = JSON.parse(fs.readFileSync(path.join(workerDir, "package-lock.json"), "utf8"));
  actual = JSON.parse(fs.readFileSync(path.join(workerDir, "node_modules/wrangler/package.json"), "utf8")).version;
} catch {
  console.error("NOT RUN: prepared Wrangler package or lockfile is missing from the private backend checkout");
  process.exit(75);
}
const expected = lock.packages?.["node_modules/wrangler"]?.version;
if (!expected || actual !== expected) {
  console.error("NOT RUN: prepared Wrangler version does not match the private backend lockfile");
  process.exit(75);
}
console.log(`Prepared Wrangler ${expected} matches the private backend lockfile.`);
NODE
then
  exit 75
fi

test_root="$(mktemp -d "${XDG_CACHE_HOME:-$HOME/.cache}/voice-page-e2e.XXXXXX")" || {
  echo "NOT RUN: cannot create the browser suite scratch directory under the cache root"
  exit 75
}
trap 'python3 -c "import shutil, sys; shutil.rmtree(sys.argv[1])" "$test_root"' EXIT
export TMPDIR="$test_root"
set -o pipefail
if ! git -C "$VOICE_BACKEND_CHECKOUT" archive "$backend_sha" worker voice/instructions.md | tar -x -C "$test_root"; then
  echo "NOT RUN: the prepared private backend checkout is missing tracked Worker files or instructions"
  exit 75
fi
export VOICE_WORKER_DIR="$test_root/worker"
ln -s "$VOICE_BACKEND_CHECKOUT/worker/node_modules" "$VOICE_WORKER_DIR/node_modules"
node test/tests.mjs
