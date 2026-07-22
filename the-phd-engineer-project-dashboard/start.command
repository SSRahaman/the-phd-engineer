#!/bin/bash
# Double-click this to START the PhD Engineer dashboard. It opens in your browser.
# Leave this window open while you use it; close it to stop the app.
cd "$(dirname "$0")" || exit 1

PORT="${PORT:-4319}"
URL="http://127.0.0.1:${PORT}"

if ! command -v node >/dev/null 2>&1; then
  echo "  ✗ Node.js isn't installed yet — double-click  setup.command  first."
  read -n 1 -s -r -p "  Press any key to close."; exit 1
fi

# Self-heal: if setup was skipped, do it now.
[ -d node_modules ] || { echo "  • First run — installing…"; npm install || { read -n 1 -s -r -p "  Install failed. Press any key."; exit 1; }; }
[ -d .next ] || { echo "  • Building…"; npm run build || { read -n 1 -s -r -p "  Build failed. Press any key."; exit 1; }; }

echo ""
echo "  Starting your dashboard at  ${URL}"
echo "  (Keep this window open. Close it to stop.)"
echo ""

# Open the browser a moment after the server boots.
( sleep 3; command -v open >/dev/null 2>&1 && open "${URL}" ) &

PORT="${PORT}" npm run start
