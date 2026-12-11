import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, '..');
const projectRoot = path.resolve(serverRoot, '..');

// Load .env from project root first, then allow server/.env overrides
dotenv.config({ path: path.join(projectRoot, '.env') });
dotenv.config({ path: path.join(serverRoot, '.env'), override: true });

function resolveFromServer(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(serverRoot, p);
}

export const config = {
  port: Number(process.env.PORT || 3000),
  // 127.0.0.1 = only reachable through the reverse proxy (Caddy/nginx). Use 0.0.0.0 for LAN testing.
  host: (process.env.HOST || '127.0.0.1').trim(),
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: process.env.NODE_ENV === 'production',
  timezone: process.env.TIMEZONE || 'Asia/Kolkata',
  authPinHash: (process.env.AUTH_PIN_HASH || '').trim(),
  authPin: (process.env.AUTH_PIN || '1234').trim(),
  sessionSecret:
    (process.env.SESSION_SECRET || '').trim() ||
    'dev-fallback-secret-change-me-in-production-32chars',
  defaultOperator: (process.env.DEFAULT_OPERATOR || 'Admin').trim(),
  dbPath: resolveFromServer(process.env.DB_PATH || './data/scanner.db'),
  googleSpreadsheetId: (process.env.GOOGLE_SHEETS_SPREADSHEET_ID || '').trim(),
  googleSheetTabName: (process.env.GOOGLE_SHEETS_TAB_NAME || 'Scans').trim(),
  googleKeyPath: resolveFromServer(
    process.env.GOOGLE_SERVICE_ACCOUNT_KEY_PATH || './credentials/google-service-account.json'
  ),
  clientDistPath: path.resolve(projectRoot, 'client', 'dist'),
};

const zonedFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: config.timezone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getZonedParts(date: Date) {
  const parts = zonedFormatter.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Sortable local timestamp, e.g. "2026-12-11 09:30:12" (in TIMEZONE, default IST) */
export function formatLocalTimestamp(isoString: string): string {
  const p = getZonedParts(new Date(isoString));
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/** UTC epoch ms of local midnight today in TIMEZONE (independent of the server's OS timezone) */
export function getStartOfTodayMs(): number {
  const today = getZonedParts(new Date());
  const guess = Date.UTC(today.year, today.month - 1, today.day);
  const g = getZonedParts(new Date(guess));
  const offsetMs = Date.UTC(g.year, g.month - 1, g.day, g.hour, g.minute, g.second) - guess;
  return guess - offsetMs;
}

/** Returns a list of fatal misconfigurations that must be fixed before running in production. */
export function validateConfig(): string[] {
  const problems: string[] = [];
  if (config.isProd) {
    const s = config.sessionSecret;
    if (s.length < 32 || s.startsWith('change-this') || s.startsWith('dev-fallback')) {
      problems.push(
        'SESSION_SECRET must be a random string of 32+ characters. Generate one with:\n' +
          '  node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"'
      );
    }
    if (!config.authPinHash && (config.authPin === '1234' || config.authPin.length < 4)) {
      problems.push(
        'Default PIN "1234" is not allowed in production. Set AUTH_PIN_HASH via:\n' +
          '  npm run hash-pin -- YOUR_PIN'
      );
    }
  }
  return problems;
}
