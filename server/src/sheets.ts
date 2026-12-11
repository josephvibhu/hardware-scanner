import fs from 'node:fs';
import { google, type sheets_v4 } from 'googleapis';
import { config, formatLocalTimestamp } from './config.js';
import {
  getPendingOrFailedScans,
  markScanSynced,
  markScanSyncFailed,
  type ScanRecord,
} from './db.js';

let sheetsClient: sheets_v4.Sheets | null = null;
let sheetReady = false;
let isSyncing = false;
let rerunRequested = false;
let lastSyncError: string | null = null;
let lastSyncAt: string | null = null;

export function isGoogleSheetsConfigured(): boolean {
  return Boolean(config.googleSpreadsheetId && fs.existsSync(config.googleKeyPath));
}

export function getGoogleSheetUrl(): string | null {
  if (!config.googleSpreadsheetId) return null;
  return `https://docs.google.com/spreadsheets/d/${config.googleSpreadsheetId}/edit`;
}

export function getSheetsStatus() {
  return {
    configured: isGoogleSheetsConfigured(),
    spreadsheetUrl: getGoogleSheetUrl(),
    tabName: config.googleSheetTabName,
    lastError: lastSyncError,
    lastSyncAt,
  };
}

function tabRange(a1: string): string {
  return `'${config.googleSheetTabName.replace(/'/g, "''")}'!${a1}`;
}

async function getClient(): Promise<sheets_v4.Sheets> {
  if (sheetsClient) return sheetsClient;
  const auth = new google.auth.GoogleAuth({
    keyFile: config.googleKeyPath,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  sheetsClient = google.sheets({ version: 'v4', auth, timeout: 15_000 });
  return sheetsClient;
}

/** Creates the tab if missing and writes a header row if the sheet is empty. */
async function ensureSheetReady(client: sheets_v4.Sheets): Promise<void> {
  if (sheetReady) return;

  const meta = await client.spreadsheets.get({
    spreadsheetId: config.googleSpreadsheetId,
    fields: 'sheets.properties.title',
  });
  const titles = (meta.data.sheets ?? []).map((s) => s.properties?.title);
  if (!titles.includes(config.googleSheetTabName)) {
    await client.spreadsheets.batchUpdate({
      spreadsheetId: config.googleSpreadsheetId,
      requestBody: {
        requests: [{ addSheet: { properties: { title: config.googleSheetTabName } } }],
      },
    });
    console.log(`[Sheets] Created missing tab "${config.googleSheetTabName}".`);
  }

  const existing = await client.spreadsheets.values.get({
    spreadsheetId: config.googleSpreadsheetId,
    range: tabRange('A1:C1'),
  });
  if (!existing.data.values?.[0]?.length) {
    await client.spreadsheets.values.update({
      spreadsheetId: config.googleSpreadsheetId,
      range: tabRange('A1:C1'),
      valueInputOption: 'RAW',
      requestBody: { values: [['Serial Number', 'Scanned At', 'Scanned By']] },
    });
  }

  sheetReady = true;
}

function parseRowNumberFromRange(updatedRange?: string | null): number | null {
  if (!updatedRange) return null;
  // e.g. "'Scans'!A5:C5" -> 5
  const match = updatedRange.match(/![A-Z]+(\d+)(?::[A-Z]+\d+)?$/);
  return match ? Number(match[1]) : null;
}

function describeError(err: unknown): string {
  const e = err as { message?: string; code?: number | string; errors?: { message?: string }[] };
  const msg = e?.errors?.[0]?.message || e?.message || String(err);
  if (String(e?.code) === '403' || /permission/i.test(msg)) {
    return `${msg} — share the Google Sheet with the service account email (Editor).`;
  }
  if (String(e?.code) === '404') {
    return `${msg} — check GOOGLE_SHEETS_SPREADSHEET_ID.`;
  }
  return msg;
}

/**
 * Pushes all pending/failed rows to Google Sheets in order.
 * Safe to call often: concurrent calls coalesce into one run + one follow-up run.
 */
export async function syncPendingScans(): Promise<{ synced: number; failed: number }> {
  if (!isGoogleSheetsConfigured()) return { synced: 0, failed: 0 };
  if (isSyncing) {
    rerunRequested = true;
    return { synced: 0, failed: 0 };
  }

  isSyncing = true;
  rerunRequested = false;
  let synced = 0;
  let failed = 0;

  try {
    const client = await getClient();

    for (let round = 0; round < 50; round++) {
      const pending = getPendingOrFailedScans(50);
      if (pending.length === 0) break;

      await ensureSheetReady(client);

      let batchFailed = false;
      for (const scan of pending) {
        try {
          const res = await client.spreadsheets.values.append({
            spreadsheetId: config.googleSpreadsheetId,
            range: tabRange('A:C'),
            // RAW = store exactly as text. USER_ENTERED would strip leading zeros,
            // convert "1E5" to 100000, or evaluate values starting with "=".
            valueInputOption: 'RAW',
            insertDataOption: 'INSERT_ROWS',
            requestBody: {
              values: [[scan.serial_number, formatLocalTimestamp(scan.scanned_at), scan.scanned_by]],
            },
          });
          markScanSynced(scan.id, parseRowNumberFromRange(res.data.updates?.updatedRange));
          synced += 1;
        } catch (err) {
          const msg = describeError(err);
          markScanSyncFailed(scan.id, msg);
          lastSyncError = msg;
          failed += 1;
          batchFailed = true;
          sheetReady = false; // re-check tab/header next time (tab may have been deleted)
          break; // retry worker picks it up in 30s
        }
      }
      if (batchFailed) break;
    }

    if (failed === 0) {
      lastSyncError = null;
      if (synced > 0) lastSyncAt = new Date().toISOString();
    }
  } catch (err) {
    lastSyncError = describeError(err);
    sheetReady = false;
    console.warn('[Sheets] Sync error:', lastSyncError);
  } finally {
    isSyncing = false;
    if (rerunRequested && failed === 0) {
      setTimeout(() => void syncPendingScans(), 0);
    }
  }

  return { synced, failed };
}

export async function removeScanFromSheetIfSynced(scan: ScanRecord): Promise<void> {
  if (!isGoogleSheetsConfigured() || scan.sync_status !== 'synced' || !scan.sheet_row_number) {
    return;
  }

  try {
    const client = await getClient();
    const row = scan.sheet_row_number;
    // Only clear the row if it still holds this exact serial (rows may have been edited/sorted)
    const check = await client.spreadsheets.values.get({
      spreadsheetId: config.googleSpreadsheetId,
      range: tabRange(`A${row}:A${row}`),
    });
    const cellVal = check.data.values?.[0]?.[0];
    if (String(cellVal || '').trim().toUpperCase() === scan.serial_number) {
      await client.spreadsheets.values.clear({
        spreadsheetId: config.googleSpreadsheetId,
        range: tabRange(`A${row}:C${row}`),
      });
    } else {
      console.warn(
        `[Sheets] Row ${row} no longer contains ${scan.serial_number}; remove it manually if needed.`
      );
    }
  } catch (err) {
    console.warn('[Sheets] Failed to clear deleted row:', describeError(err));
  }
}

export function startSyncWorker(): void {
  if (!isGoogleSheetsConfigured()) {
    console.log('[Sheets] Google Sheets sync not configured (local SQLite + Excel export active).');
    if (config.googleSpreadsheetId && !fs.existsSync(config.googleKeyPath)) {
      console.warn(`[Sheets] Spreadsheet ID set but key file missing at: ${config.googleKeyPath}`);
    }
    return;
  }

  console.log(`[Sheets] Live Google Sheets sync enabled (tab: "${config.googleSheetTabName}").`);
  void syncPendingScans();
  setInterval(() => void syncPendingScans(), 30_000);
}
