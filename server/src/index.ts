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

app.use(express.json({ limit: '64kb' }));
app.use(cookieParser());

// Build API router so it works identically at /api and /hardware-scanner/api
const apiRouter = express.Router();
apiRouter.use((_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});

apiRouter.get('/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

apiRouter.get('/auth/me', (req, res) => {
  const token = req.cookies?.[SESSION_COOKIE_NAME];
  const authenticated = verifySessionToken(token);
  res.json({
    authenticated,
    defaultOperator: config.defaultOperator,
    sheets: authenticated ? getSheetsStatus() : undefined,
  });
});

apiRouter.post('/auth/login', (req, res) => {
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
  setSessionCookie(res, token, req.secure);
  res.json({
    ok: true,
    defaultOperator: config.defaultOperator,
    sheets: getSheetsStatus(),
  });
});

apiRouter.post('/auth/logout', (req, res) => {
  clearSessionCookie(res, req.secure);
  res.json({ ok: true });
});

apiRouter.post('/scans', requireAuth, async (req, res) => {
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

apiRouter.get('/scans', requireAuth, (req, res) => {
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

apiRouter.delete('/scans/:id', requireAuth, async (req, res) => {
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

apiRouter.post('/scans/sync', requireAuth, async (_req, res) => {
  resetFailedScansToPending();
  const result = await syncPendingScans();
  res.json({
    ok: true,
    ...result,
    stats: getStats(),
    sheets: getSheetsStatus(),
  });
});

apiRouter.get('/scans/export.xlsx', requireAuth, async (req, res) => {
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

apiRouter.use((_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use('/api', apiRouter);
app.use('/hardware-scanner/api', apiRouter);

// Ensure trailing slash on /hardware-scanner so relative asset & API paths resolve cleanly
app.use((req, res, next) => {
  const pathOnly = req.originalUrl.split('?')[0];
  if (pathOnly === '/hardware-scanner') {
    const qs = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    res.redirect(302, `/hardware-scanner/${qs}`);
    return;
  }
  next();
});

// Serve built PWA static assets at both / and /hardware-scanner/
if (fs.existsSync(config.clientDistPath)) {
  const staticHandler = express.static(config.clientDistPath, {
    setHeaders: (res, filePath) => {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  });

  app.use('/hardware-scanner', staticHandler);
  app.use('/', staticHandler);

  app.get(['/hardware-scanner/*', '*'], (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/hardware-scanner/api')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.clientDistPath, 'index.html'));
  });
} else {
  console.warn(
    `[Server] Frontend build not found at ${config.clientDistPath} — run "npm run build".`
  );
}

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
