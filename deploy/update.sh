#!/usr/bin/env bash
# Re-deploy after copying/pulling new code into /opt/hardware-scanner.
# Usage:  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Backing up database"
npm run backup || echo "(no database yet, skipping backup)"

echo "==> Installing dependencies"
npm --prefix server ci || npm --prefix server install
npm --prefix client ci || npm --prefix client install

echo "==> Building"
npm run build

echo "==> Restarting service"
sudo systemctl restart scanner
sleep 2
curl -fsS http://127.0.0.1:3000/api/health && echo && echo "==> Deploy OK"
