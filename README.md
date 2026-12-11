# Gateway Hardware Scanner — `scan.gatewayelectronics.in`

Phone-camera PWA for scanning SSD / HDD / hardware serial numbers into a database, with live Google Sheets sync and Excel export.

| Result | What you see / hear |
| :--- | :--- |
| **Added** | Full-screen **green** flash, high double-beep, short vibration, serial shown + **Undo** (15 s) + "In Google Sheet" badge |
| **Not added — already scanned** | Full-screen **red** flash, low buzz, double vibration, shows when/by whom it was first scanned |
| **Not added — error** | Full-screen **red** flash, error tone, exact reason + **Retry** button (network errors) |
| **Saving…** | Blue card while waiting for the server — nothing is ever shown as "added" until the server confirms |

**Reliability:** every scan is committed to SQLite (`UNIQUE` serial) before the phone shows green. Google Sheets sync runs in the background with automatic retries, so a Google outage never loses a scan.

---

## Requirements
- **Node.js 22.13+** (uses built-in `node:sqlite` — no native build tools needed)
- Ubuntu on Lightsail (other distros work; adjust package commands)

## Local test (desktop)
```bash
cd hardware-scanner
npm run install:all
cp .env.example .env          # default PIN 1234 works locally
npm run build
npm start                     # http://localhost:3000
```
> Phones need **HTTPS** for the camera, so test the camera on the real domain.

---

## Deploy to AWS Lightsail

### 1. DNS + firewall
- DNS for `gatewayelectronics.in` → add **A record** `scan` → your Lightsail **static IP**.
- Lightsail → Networking → allow **TCP 80** and **TCP 443**.

### 2. Install Node 22
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v   # must be v22.13 or newer
```

### 3. Upload & configure
```bash
sudo mkdir -p /opt/hardware-scanner && sudo chown -R $USER:$USER /opt/hardware-scanner
# copy the project here (scp / rsync / git), WITHOUT node_modules, then:
cd /opt/hardware-scanner
npm run install:all
cp .env.example .env

npm run hash-pin -- YOUR_PIN                                              # -> AUTH_PIN_HASH
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"  # -> SESSION_SECRET
nano .env     # paste both values (+ Google Sheets settings, see below)

npm run build
```
> The server **refuses to start in production** with the default PIN or default session secret — that's intentional.

### 4. Run as a service
```bash
sudo cp deploy/scanner.service /etc/systemd/system/scanner.service
# If your Linux user isn't "ubuntu", edit User= in that file first
sudo systemctl daemon-reload
sudo systemctl enable --now scanner
curl http://127.0.0.1:3000/api/health        # -> {"ok":true,...}
journalctl -u scanner -f                      # live logs
```

### 5. HTTPS — pick ONE

Check what already uses port 80: `sudo ss -ltnp | grep ':80 '`

**A) Nothing on port 80 → Caddy (simplest, auto-SSL)**
```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

**B) nginx already running (other sites on this server) → nginx + certbot**
```bash
sudo cp deploy/nginx-scan.conf /etc/nginx/sites-available/scan.gatewayelectronics.in
sudo ln -s /etc/nginx/sites-available/scan.gatewayelectronics.in /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d scan.gatewayelectronics.in
```
*(Bitnami/Apache stacks: proxy `scan.gatewayelectronics.in` → `http://127.0.0.1:3000` in a vhost instead.)*

Open **https://scan.gatewayelectronics.in** 🎉

### 6. Daily backups (recommended)
```bash
crontab -e
# add:
0 2 * * * cd /opt/hardware-scanner && npm run backup >> /opt/hardware-scanner/server/backups/backup.log 2>&1
```
Keeps the newest 30 snapshots in `server/backups/`. Restore = stop service, copy a snapshot over `server/data/scanner.db`, start service.
Also consider enabling Lightsail **automatic instance snapshots**.

### Updating later
Copy new code over (keep `.env`, `server/data/`, `server/credentials/`), then:
```bash
bash deploy/update.sh      # backup -> install -> build -> restart -> health check
```

---

## Google Sheets live sync (optional)
1. [Google Cloud Console](https://console.cloud.google.com/) → create a project → **enable Google Sheets API**.
2. **IAM & Admin → Service Accounts → Create** (e.g. `scanner-sync`) → **Keys → Add key → JSON**.
3. Upload the JSON to `/opt/hardware-scanner/server/credentials/google-service-account.json`
   (`chmod 600` it).
4. Open your Google Sheet → **Share** → paste the `client_email` from the JSON → **Editor**.
5. In `.env`:
   ```env
   GOOGLE_SHEETS_SPREADSHEET_ID=<the long id from the sheet URL>
   GOOGLE_SHEETS_TAB_NAME=Scans
   ```
6. `sudo systemctl restart scanner` — the tab and header row are created automatically.

Serials are written as **plain text** (leading zeros and values like `1E5` are preserved exactly).
Problems show up in **History → Export & Sync** with the exact error (e.g. "share the sheet with the service account").

---

## Install on phones
- **Android (Chrome):** ⋮ menu → **Install app** / **Add to Home screen**
- **iPhone (Safari):** Share → **Add to Home Screen**

## Scanning tips for SSD/HDD labels
- Use **Barcode** mode for the 1D `S/N` barcode, **QR / 2D** for QR/DataMatrix.
- Fill the green box with *only* the S/N barcode — the scanner ignores codes outside the box.
- Labels with many barcodes? Turn on **Confirm each** to approve every read.
- Glossy/dark labels: use the **torch** button and zoom ~1.5–2x instead of moving very close.
- Torn label? Tap **Type** to enter the serial manually.
