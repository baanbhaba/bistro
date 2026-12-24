#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
URL="http://127.0.0.1:4173/"

if ! ss -ltn | grep -q ':4173 '; then
  cd "$APP_DIR"
  nohup npm run dev >/tmp/bistro-web.log 2>&1 &
  for _ in $(seq 1 30); do
    if ss -ltn | grep -q ':4173 '; then
      break
    fi
    sleep 0.2
  done
fi

exec xdg-open "$URL"
