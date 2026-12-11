/**
 * Creates a consistent, point-in-time copy of the SQLite database (safe while the app is running).
 * Usage:  npm run backup          (keeps the newest 30 backups)
 * Cron:   0 2 * * * cd /opt/hardware-scanner && npm run backup >> /var/log/scanner-backup.log 2>&1
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';

const KEEP = Number(process.env.BACKUP_KEEP || 30);
const backupDir = path.resolve(path.dirname(config.dbPath), '..', 'backups');
fs.mkdirSync(backupDir, { recursive: true });

if (!fs.existsSync(config.dbPath)) {
  console.error(`[Backup] Database not found at ${config.dbPath}`);
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
const target = path.join(backupDir, `scanner-${stamp}.db`);

const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA busy_timeout = 5000;');
db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
const count = (db.prepare('SELECT COUNT(*) AS c FROM scans').get() as { c: number }).c;
db.close();

console.log(`[Backup] ${count} scans -> ${target}`);

const files = fs
  .readdirSync(backupDir)
  .filter((f) => /^scanner-.*\.db$/.test(f))
  .sort()
  .reverse();
for (const old of files.slice(KEEP)) {
  fs.unlinkSync(path.join(backupDir, old));
  console.log(`[Backup] Pruned ${old}`);
}
