#!/usr/bin/env bash
# Checks for the static site, the way the factory's acceptance station runs them (no network).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
python3 - <<'PY'
import html.parser, os, re, sys, urllib.parse
root = os.getcwd(); problems = []
class P(html.parser.HTMLParser):
    def __init__(s): super().__init__(); s.refs = []; s.stack = []
    def handle_starttag(s, tag, attrs):
        a = dict(attrs)
        for k in ("href", "src"):
            if a.get(k): s.refs.append((tag, k, a[k]))
        if tag not in ("meta","link","img","br","hr","input","source","path","circle","rect","line","polyline","polygon","use","stop","wbr"): s.stack.append(tag)
    def handle_endtag(s, tag):
        if s.stack and s.stack[-1] == tag: s.stack.pop()
        elif tag in s.stack: problems.append(f"index.html: unbalanced </{tag}> (open: {s.stack[-3:]})")
pages = [f for f in os.listdir(root) if f.endswith(".html")]
if not pages: problems.append("no .html page at the root")
for page in pages:
    text = open(page, encoding="utf-8").read()
    if not text.lstrip().lower().startswith("<!doctype html>"): problems.append(f"{page}: missing <!doctype html>")
    p = P(); p.feed(text)
    if p.stack: problems.append(f"{page}: unclosed tags {p.stack}")
    for tag, k, ref in p.refs:
        if ref.startswith(("http://", "https://", "mailto:", "tel:", "#", "data:")): 
            if ref.startswith("http://"): problems.append(f"{page}: insecure http reference {ref}")
            continue
        path = urllib.parse.unquote(ref.split("#")[0].split("?")[0])
        if path and not os.path.exists(os.path.join(root, path)): problems.append(f"{page}: {tag} {k}={ref} points to a missing file")
    for m in re.finditer(r"<script[^>]*src=\"(https?://[^\"]+)\"", text):
        problems.append(f"{page}: external script {m.group(1)} (external scripts need an explicit decision in AGENTS.md)")
cname = open("CNAME").read().strip() if os.path.exists("CNAME") else ""
if cname != "kirangaikwad.com": problems.append(f"CNAME is {cname!r}, expected kirangaikwad.com")
for line in problems: print(line)
print(f"{len(pages)} page(s) checked")
sys.exit(1 if problems else 0)
PY

echo "== worker"
if [ -d worker ]; then
  if bash worker/test/run_tests.sh; then
    :
  else
    status=$?
    if [ "$status" -eq 75 ]; then
      echo "worker tests NOT RUN (toolchain, network or keys unavailable) - not a pass"
    fi
    exit "$status"
  fi
else
  echo "(no worker/ directory; nothing to run)"
fi

echo "== page"
if [ -d page ]; then
  # The page suite runs the checks that can run (no-worker degradation, the
  # worker's 429 path, the UI) and reports NOT RUN (75) for the live
  # session when it cannot exist (no OPENAI_API_KEY, no network or no
  # browser). The test starts its own worker, so no deployed worker URL is
  # needed.
  if bash page/test/run_tests.sh; then
    :
  else
    status=$?
    if [ "$status" -eq 75 ]; then
      echo "page tests NOT RUN (worker, network, browser or keys unavailable) - not a pass"
    fi
    exit "$status"
  fi
else
  echo "(no page/ directory; nothing to run)"
fi

echo "all checks passed"
