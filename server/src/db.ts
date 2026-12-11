import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, getStartOfTodayMs } from './config.js';

export type SyncStatus = 'pending' | 'synced' | 'failed';

export interface ScanRecord {
  id: number;
  serial_number: string;
  scanned_at: string;
  scanned_by: string;
  sync_status: SyncStatus;
  sync_error: string | null;
  sheet_row_number: number | null;
  created_at_ms: number;
}

export interface ScanStats {
  total: number;
  today: number;
  pendingSync: number;
  failedSync: number;
}

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

const db = new DatabaseSync(config.dbPath);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;

  CREATE TABLE IF NOT EXISTS scans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    serial_number TEXT NOT NULL UNIQUE,
    scanned_at TEXT NOT NULL,
    scanned_by TEXT NOT NULL,
    sync_status TEXT NOT NULL DEFAULT 'pending',
    sync_error TEXT,
    sheet_row_number INTEGER,
    created_at_ms INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_scans_created_at ON scans(created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_scans_sync_status ON scans(sync_status);
`);

/**
 * Normalizes a scanned/typed serial:
 *  - strips control chars (incl. GS1 FNC1 / group separators from DataMatrix)
 *  - strips label prefixes like "S/N:", "SN:", "SERIAL NO:" that some QR codes embed
 *  - trims + uppercases so "abc123" and "ABC123 " are treated as the same drive
 */
export function normalizeSerial(raw: string): string {
  return raw
    .replace(/[\x00-\x1F\x7F]+/g, '')
    .trim()
    .replace(/^(S\/N|SN|SERIAL(\s*(NO\.?|NUMBER))?)\s*[:#]\s*/i, '')
    .trim()
    .toUpperCase();
}

/** Returns an error message if the normalized serial is not acceptable, else null. */
export function validateSerial(serial: string): string | null {
  if (serial.length < 3) return 'Serial number too short (min 3 characters).';
  if (serial.length > 64) return 'Code too long to be a serial number (max 64). Wrong barcode?';
  if (!/^[\x20-\x7E]+$/.test(serial)) return 'Serial contains unsupported characters. Wrong barcode?';
  return null;
}

export function getScanBySerial(serialNumber: string): ScanRecord | null {
  const stmt = db.prepare('SELECT * FROM scans WHERE serial_number = ? LIMIT 1');
  const row = stmt.get(serialNumber) as ScanRecord | undefined;
  return row ?? null;
}

export function getScanById(id: number): ScanRecord | null {
  const stmt = db.prepare('SELECT * FROM scans WHERE id = ? LIMIT 1');
  const row = stmt.get(id) as ScanRecord | undefined;
  return row ?? null;
}

export type InsertScanResult =
  | { status: 'added'; scan: ScanRecord }
  | { status: 'duplicate'; existing: ScanRecord };

export function insertScan(serialRaw: string, scannedByRaw: string): InsertScanResult {
  const serial = normalizeSerial(serialRaw);
  const scannedBy = scannedByRaw.trim().slice(0, 40) || config.defaultOperator;
  const now = new Date();
  const isoNow = now.toISOString();
  const nowMs = now.getTime();

  try {
    const stmt = db.prepare(`
      INSERT INTO scans (serial_number, scanned_at, scanned_by, sync_status, created_at_ms)
      VALUES (?, ?, ?, 'pending', ?)
    `);
    const info = stmt.run(serial, isoNow, scannedBy, nowMs);
    const id = Number(info.lastInsertRowid);
    const created = getScanById(id)!;
    return { status: 'added', scan: created };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('UNIQUE') || msg.includes('constraint')) {
      const existing = getScanBySerial(serial);
      if (existing) {
        return { status: 'duplicate', existing };
      }
    }
    throw err;
  }
}

export interface ListScansOptions {
  search?: string;
  range?: 'today' | '7d' | 'all';
  limit?: number;
}

export function listScans(options: ListScansOptions = {}): ScanRecord[] {
  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (options.search && options.search.trim()) {
    const q = `%${options.search.trim().toUpperCase()}%`;
    conditions.push('(serial_number LIKE ? OR UPPER(scanned_by) LIKE ?)');
    params.push(q, q);
  }

  if (options.range === 'today') {
    conditions.push('created_at_ms >= ?');
    params.push(getStartOfTodayMs());
  } else if (options.range === '7d') {
    conditions.push('created_at_ms >= ?');
    params.push(Date.now() - 7 * 24 * 60 * 60 * 1000);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const limitClause = options.limit ? `LIMIT ${Math.max(1, Math.min(options.limit, 10000))}` : '';

  const stmt = db.prepare(`
    SELECT * FROM scans
    ${whereClause}
    ORDER BY created_at_ms DESC, id DESC
    ${limitClause}
  `);

  return stmt.all(...params) as unknown as ScanRecord[];
}

export function getStats(): ScanStats {
  const todayMs = getStartOfTodayMs();
  const total = (db.prepare('SELECT COUNT(*) as c FROM scans').get() as { c: number }).c;
  const today = (
    db.prepare('SELECT COUNT(*) as c FROM scans WHERE created_at_ms >= ?').get(todayMs) as {
      c: number;
    }
  ).c;
  const pendingSync = (
    db.prepare("SELECT COUNT(*) as c FROM scans WHERE sync_status = 'pending'").get() as {
      c: number;
    }
  ).c;
  const failedSync = (
    db.prepare("SELECT COUNT(*) as c FROM scans WHERE sync_status = 'failed'").get() as {
      c: number;
    }
  ).c;

  return { total, today, pendingSync, failedSync };
}

export function getPendingOrFailedScans(limit = 50): ScanRecord[] {
  const stmt = db.prepare(`
    SELECT * FROM scans
    WHERE sync_status IN ('pending', 'failed')
    ORDER BY created_at_ms ASC, id ASC
    LIMIT ?
  `);
  return stmt.all(limit) as unknown as ScanRecord[];
}

export function markScanSynced(id: number, sheetRowNumber: number | null): void {
  db.prepare(`
    UPDATE scans
    SET sync_status = 'synced', sync_error = NULL, sheet_row_number = ?
    WHERE id = ?
  `).run(sheetRowNumber, id);
}

export function markScanSyncFailed(id: number, errorMessage: string): void {
  db.prepare(`
    UPDATE scans
    SET sync_status = 'failed', sync_error = ?
    WHERE id = ?
  `).run(errorMessage.slice(0, 500), id);
}

export function resetFailedScansToPending(): number {
  const info = db
    .prepare("UPDATE scans SET sync_status = 'pending', sync_error = NULL WHERE sync_status = 'failed'")
    .run();
  return Number(info.changes);
}

export function deleteScanById(id: number): ScanRecord | null {
  const existing = getScanById(id);
  if (!existing) return null;
  db.prepare('DELETE FROM scans WHERE id = ?').run(id);
  return existing;
}

export function closeDb(): void {
  try {
    db.close();
  } catch {
    // already closed
  }
}
