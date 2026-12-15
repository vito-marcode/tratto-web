#!/bin/sh
# Runs test/sync.harness.html in headless Chrome against an in-memory Drive and prints each check.
# Exit code 0 only if every check passed.
cd "$(dirname "$0")/.." || exit 1
CHROME=${CHROME:-"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"}
PORT=${PORT:-8791}
python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null' EXIT
sleep 1
# virtual time: the test's waits (30 s polls) pass instantly; the budget only caps a hang
OUT=$("$CHROME" --headless=new --disable-gpu --window-size=1400,900 --virtual-time-budget=1200000 \
  --dump-dom "http://127.0.0.1:$PORT/test/sync.harness.html" 2>/dev/null | grep -o '<title>[^<]*' | sed 's/<title>//')
echo "$OUT" | sed 's/^[A-Z]* :: //' | tr '|' '\n' | sed 's/^ //'
case "$OUT" in PASSED*) exit 0 ;; *) exit 1 ;; esac
