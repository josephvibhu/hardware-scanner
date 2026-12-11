import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { config, formatLocalTimestamp, validateConfig } from './config.js';
import {
  clearLoginFailures,
  clearSessionCookie,
  createSessionToken,
  getLoginLockout,
  recordLoginFailure,
  requireAuth,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  verifyPin,
  verifySessionToken,
} from './auth.js';
import {
  closeDb,
  deleteScanById,
  getStats,
  insertScan,
  listScans,
  normalizeSerial,
  resetFailedScansToPending,
  validateSerial,
} from './db.js';
import { generateScansWorkbook } from './excel.js';
import {
  getSheetsStatus,
  removeScanFromSheetIfSynced,
  startSyncWorker,
  syncPendingScans,
} from './sheets.js';

const configProblems = validateConfig();
if (configProblems.length > 0) {
  console.error('\n[Server] Refusing to start — fix these in .env:\n');
  configProblems.forEach((p) => console.error(` ✖ ${p}\n`));
  process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Same-origin app: no CORS needed (and allowing any origin with credentials would be unsafe).
app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());
app.use('/api', (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// Health check (unauthenticated)
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

// Auth routes
app.get('/api/auth/me', (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const authenticated = verifySessionToken(token);
  res.json({
    authenticated,
    defaultOperator: config.defaultOperator,
    sheets: authenticated ? getSheetsStatus() : undefined,
  });
});

app.post('/api/auth/login', (req, res) => {
  const ip = req.ip || 'unknown';
  const lockedForSec = getLoginLockout(ip);
  if (lockedForSec > 0) {
    res.status(429).json({
      error: `Too many wrong attempts. Try again in ${Math.ceil(lockedForSec / 60)} min.`,
    });
    return;
  }

  const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
  if (!verifyPin(pin)) {
    recordLoginFailure(ip);
    res.status(401).json({ error: 'Incorrect PIN or password.' });
    return;
  }

  clearLoginFailures(ip);
  const token = createSessionToken();
  setSessionCookie(res, token);
  res.json({
    ok: true,
    defaultOperator: config.defaultOperator,
    sheets: getSheetsStatus(),
  });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

// Protected Scan API routes
app.post('/api/scans', requireAuth, async (req, res) => {
  const rawSerial = typeof req.body?.serial_number === 'string' ? req.body.serial_number : '';
  const scannedBy =
    typeof req.body?.scanned_by === 'string' && req.body.scanned_by.trim()
      ? req.body.scanned_by.trim()
      : config.defaultOperator;

  const cleaned = normalizeSerial(rawSerial);
  const invalidReason = validateSerial(cleaned);
  if (invalidReason) {
    res.status(400).json({ status: 'error', error: invalidReason });
    return;
  }

  try {
    const result = insertScan(cleaned, scannedBy);
    const stats = getStats();

    if (result.status === 'duplicate') {
      res.status(409).json({
        status: 'duplicate',
        message: 'Duplicate serial number — NOT added.',
        existing: {
          ...result.existing,
          scanned_at_local: formatLocalTimestamp(result.existing.scanned_at),
        },
        stats,
      });
      return;
    }

    // Trigger non-blocking Google Sheets sync immediately
    void syncPendingScans();

    res.status(201).json({
      status: 'added',
      message: 'Serial number added.',
      scan: {
        ...result.scan,
        scanned_at_local: formatLocalTimestamp(result.scan.scanned_at),
      },
      stats,
    });
  } catch (err) {
    console.error('[API] Failed to insert scan:', err);
    res.status(500).json({
      status: 'error',
      error: 'Server error while saving scan.',
    });
  }
});

app.get('/api/scans', requireAuth, (req, res) => {
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const rangeParam = typeof req.query.range === 'string' ? req.query.range : 'all';
  const range: 'today' | '7d' | 'all' =
    rangeParam === 'today' || rangeParam === '7d' ? rangeParam : 'all';
  const limit = req.query.limit ? Number(req.query.limit) : 500;

  const scans = listScans({ search, range, limit }).map((s) => ({
    ...s,
    scanned_at_local: formatLocalTimestamp(s.scanned_at),
  }));

  res.json({
    scans,
    stats: getStats(),
    sheets: getSheetsStatus(),
  });
});

app.delete('/api/scans/:id', requireAuth, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid scan ID.' });
    return;
  }

  const deleted = deleteScanById(id);
  if (!deleted) {
    res.status(404).json({ error: 'Scan not found.' });
    return;
  }

  // Best-effort clear in Google Sheets if already synced
  void removeScanFromSheetIfSynced(deleted);

  res.json({
    ok: true,
    deleted: {
      ...deleted,
      scanned_at_local: formatLocalTimestamp(deleted.scanned_at),
    },
    stats: getStats(),
  });
});

app.post('/api/scans/sync', requireAuth, async (_req, res) => {
  resetFailedScansToPending();
  const result = await syncPendingScans();
  res.json({
    ok: true,
    ...result,
    stats: getStats(),
    sheets: getSheetsStatus(),
  });
});

app.get('/api/scans/export.xlsx', requireAuth, async (req, res) => {
  const rangeParam = typeof req.query.range === 'string' ? req.query.range : 'all';
  const range: 'today' | '7d' | 'all' =
    rangeParam === 'today' || rangeParam === '7d' ? rangeParam : 'all';
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;

  const scans = listScans({ search, range });
  const buffer = await generateScansWorkbook(scans);

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `hardware-scans-${range}-${dateTag}.xlsx`;

  res.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
});

// Serve built PWA static assets in production
if (fs.existsSync(config.clientDistPath)) {
  // Hashed /assets/* files never change -> cache forever. index.html must always be fresh
  // so phones pick up new deploys immediately.
  app.use(
    express.static(config.clientDistPath, {
      setHeaders: (res, filePath) => {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.clientDistPath, 'index.html'));
  });
} else {
  console.warn(`[Server] Frontend build not found at ${config.clientDistPath} — run "npm run build".`);
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

startSyncWorker();

const server = app.listen(config.port, config.host, () => {
  console.log(`[Server] Hardware Scanner running on http://${config.host}:${config.port}`);
  console.log(`[Server] SQLite DB: ${config.dbPath}`);
});

function shutdown(signal: string) {
  console.log(`[Server] ${signal} received, shutting down...`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => {
    closeDb();
    process.exit(0);
  }, 5000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
