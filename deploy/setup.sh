#!/usr/bin/env bash
# One-command setup for AWS Lightsail (Ubuntu/Debian)
# Usage: bash deploy/setup.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_USER="$(whoami)"
DOMAIN="scan.gatewayelectronics.in"

echo "=========================================="
echo " Gateway Hardware Scanner — Server Setup"
echo "=========================================="
echo "Directory : $APP_DIR"
echo "User      : $APP_USER"
echo "Domain    : $DOMAIN"
echo ""

# 1. Ensure Node.js 22+ is installed
NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE=1
else
  NODE_MAJOR="$(node -v | sed 's/^v//' | cut -d. -f1)"
  if [ "$NODE_MAJOR" -lt 22 ]; then
    NEED_NODE=1
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  echo "==> Installing Node.js 22 LTS..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
echo "==> Node.js $(node -v) ready"

# 2. Install dependencies & build
cd "$APP_DIR"
echo "==> Installing packages..."
npm run install:all

# 3. Create .env if missing
if [ ! -f "$APP_DIR/.env" ]; then
  echo ""
  echo "==> Configuring .env"
  read -r -s -p "Set your login PIN / password (min 4 chars): " USER_PIN
  echo ""
  while [ "${#USER_PIN}" -lt 4 ]; do
    read -r -s -p "Too short. Enter a PIN/password (min 4 chars): " USER_PIN
    echo ""
  done

  PIN_HASH="$(node -e "const b = require('./server/node_modules/bcryptjs'); console.log(b.hashSync(process.argv[1], 10));" "$USER_PIN")"
  SESSION_SECRET="$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")"

  read -r -p "Default operator name [Admin]: " OPERATOR_NAME
  OPERATOR_NAME="${OPERATOR_NAME:-Admin}"

  read -r -p "Google Spreadsheet ID (leave blank to add later): " SHEET_ID
  read -r -p "Google Sheet tab name [Scans]: " SHEET_TAB
  SHEET_TAB="${SHEET_TAB:-Scans}"

  cat > "$APP_DIR/.env" <<EOF
PORT=3000
HOST=127.0.0.1
NODE_ENV=production
TIMEZONE=Asia/Kolkata
AUTH_PIN_HASH=$PIN_HASH
SESSION_SECRET=$SESSION_SECRET
DEFAULT_OPERATOR=$OPERATOR_NAME
DB_PATH=./data/scanner.db
GOOGLE_SHEETS_SPREADSHEET_ID=$SHEET_ID
GOOGLE_SHEETS_TAB_NAME=$SHEET_TAB
GOOGLE_SERVICE_ACCOUNT_KEY_PATH=./credentials/google-service-account.json
EOF
  chmod 600 "$APP_DIR/.env"
  echo "==> .env created"
else
  echo "==> Existing .env found, keeping it"
fi

mkdir -p "$APP_DIR/server/credentials" "$APP_DIR/server/data"

echo "==> Building frontend PWA & backend..."
npm run build

# 4. Install systemd service using actual path & user
echo "==> Installing systemd service (scanner.service)..."
NODE_BIN="$(command -v node)"
sudo tee /etc/systemd/system/scanner.service >/dev/null <<EOF
[Unit]
Description=Gateway Electronics Hardware Barcode Scanner
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$APP_USER
WorkingDirectory=$APP_DIR/server
Environment=NODE_ENV=production
ExecStart=$NODE_BIN --disable-warning=ExperimentalWarning $APP_DIR/server/dist/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now scanner
sudo systemctl restart scanner
sleep 2

echo "==> Checking local health..."
curl -fsS http://127.0.0.1:3000/api/health && echo ""

# 5. HTTPS Reverse Proxy (Caddy or Nginx)
echo ""
if command -v nginx >/dev/null 2>&1 && sudo systemctl is-active --quiet nginx; then
  echo "==> Detected active nginx. Installing site config for $DOMAIN..."
  sudo cp "$APP_DIR/deploy/nginx-scan.conf" "/etc/nginx/sites-available/$DOMAIN"
  sudo ln -sf "/etc/nginx/sites-available/$DOMAIN" "/etc/nginx/sites-enabled/$DOMAIN"
  sudo nginx -t && sudo systemctl reload nginx
  if command -v certbot >/dev/null 2>&1; then
    echo "==> Provisioning HTTPS certificate with certbot..."
    sudo certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos --register-unsafely-without-email || \
      echo "Run manually once DNS points here: sudo certbot --nginx -d $DOMAIN"
  else
    echo "Run to enable HTTPS: sudo apt install -y certbot python3-certbot-nginx && sudo certbot --nginx -d $DOMAIN"
  fi
elif ! sudo ss -ltnp | grep -q ':80 '; then
  echo "==> Port 80 is free. Installing Caddy for automatic HTTPS ($DOMAIN)..."
  if ! command -v caddy >/dev/null 2>&1; then
    sudo apt-get update -y
    sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    sudo apt-get update -y && sudo apt-get install -y caddy
  fi
  sudo cp "$APP_DIR/deploy/Caddyfile" /etc/caddy/Caddyfile
  sudo systemctl enable --now caddy
  sudo systemctl reload caddy
else
  echo "==> Something else is already listening on port 80 (e.g. Apache/Bitnami)."
  echo "    Proxy https://$DOMAIN -> http://127.0.0.1:3000 in your existing web server."
fi

echo ""
echo "=========================================="
echo " Setup Complete!"
echo " App URL : https://$DOMAIN"
echo " Logs    : journalctl -u scanner -f"
echo "=========================================="
