#!/bin/bash
# Double-click this to SET UP the PhD Engineer dashboard. No terminal knowledge
# needed — it installs everything for you. (macOS: right-click → Open the first
# time if Gatekeeper warns.)
cd "$(dirname "$0")" || exit 1

echo ""
echo "  ┌───────────────────────────────────────────────┐"
echo "  │   The PhD Engineer — one-time setup            │"
echo "  └───────────────────────────────────────────────┘"
echo ""

# 1) Node.js — the engine this app runs on.
if ! command -v node >/dev/null 2>&1; then
  echo "  ✗ Node.js is not installed."
  echo ""
  echo "    Please install it once (free, 2 minutes):"
  echo "      1. Open  https://nodejs.org"
  echo "      2. Download the big green 'LTS' button and run the installer."
  echo "      3. Then double-click this setup file again."
  echo ""
  read -n 1 -s -r -p "  Press any key to close."
  exit 1
fi
echo "  ✓ Node.js found ($(node -v))"

# 2) Dependencies.
echo "  • Installing (first time can take a few minutes)…"
if npm install; then
  echo "  ✓ Installed."
else
  echo "  ✗ Install failed. Check your internet connection and try again."
  read -n 1 -s -r -p "  Press any key to close."
  exit 1
fi

# 3) Build (so it starts fast every time).
echo "  • Preparing the app…"
npm run build >/dev/null 2>&1 && echo "  ✓ Ready." || echo "  • (will build on first start)"

echo ""
echo "  All set!  Now double-click  start.command  to open your dashboard."
echo ""
read -n 1 -s -r -p "  Press any key to close."
