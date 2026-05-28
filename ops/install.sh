#!/usr/bin/env bash
# Canopy installer — sets up Node deps, initializes DB, registers launchd service.
# Run from inside ~/Canopy:   bash ops/install.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "▸ Canopy installer"
echo "  root: $ROOT"

# 1. Node check
if ! command -v node >/dev/null 2>&1; then
  echo "✗ node not found. Install via 'brew install node' first."
  exit 1
fi
NODE_VERSION="$(node -v)"
echo "  node: $NODE_VERSION"

# 2. .env check
if [[ ! -f .env ]]; then
  echo "▸ Creating .env from .env.example"
  cp .env.example .env
  echo "  ⚠  Edit ~/Canopy/.env to add API keys when you have them."
fi

# 3. Install deps
echo "▸ Installing npm dependencies"
npm install --silent

# 4. Initialize DB
echo "▸ Initializing database"
npm run init-db

# 5. Install launchd plist (with $HOME substituted)
PLIST_SRC="$ROOT/ops/ai.canopy.backend.plist"
PLIST_DEST="$HOME/Library/LaunchAgents/ai.canopy.backend.plist"

echo "▸ Installing launchd service"
NODE_BIN="$(command -v node)"
mkdir -p "$HOME/Library/LaunchAgents"
sed -e "s|/Users/dwight/Canopy|$ROOT|g" \
    -e "s|/usr/local/bin/node|$NODE_BIN|g" \
    "$PLIST_SRC" > "$PLIST_DEST"

# Unload first if it's already loaded (idempotent).
launchctl unload "$PLIST_DEST" 2>/dev/null || true
launchctl load "$PLIST_DEST"

echo ""
echo "✓ Canopy installed and started."
echo ""
echo "  Status:    launchctl list | grep canopy"
echo "  Logs:      tail -f $ROOT/logs/backend.log"
echo "  Stop:      launchctl unload $PLIST_DEST"
echo "  Start:     launchctl load   $PLIST_DEST"
echo "  Restart:   launchctl kickstart -k gui/\$(id -u)/ai.canopy.backend"
echo ""
echo "  Open: http://localhost:3000"
echo ""
