import ExcelJS from 'exceljs';
import type { ScanRecord } from './db.js';
import { formatLocalTimestamp } from './config.js';

export async function generateScansWorkbook(scans: ScanRecord[]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Gateway Electronics Hardware Scanner';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Hardware Scans', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = [
    { header: '#', key: 'index', width: 8 },
    { header: 'Serial Number', key: 'serial_number', width: 32 },
    { header: 'Scanned At', key: 'scanned_at', width: 24 },
    { header: 'Scanned By', key: 'scanned_by', width: 20 },
    { header: 'Google Sheets Sync', key: 'sync_status', width: 20 },
  ];

  // Style header row
  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
    cell.border = {
      bottom: { style: 'medium', color: { argb: 'FF334155' } },
    };
  });

  scans.forEach((scan, i) => {
    const row = sheet.addRow({
      index: i + 1,
      serial_number: scan.serial_number,
      scanned_at: formatLocalTimestamp(scan.scanned_at),
      scanned_by: scan.scanned_by,
      sync_status:
        scan.sync_status === 'synced'
          ? 'Synced'
          : scan.sync_status === 'failed'
            ? 'Failed'
            : 'Pending',
    });

    row.height = 21;
    if (i % 2 === 1) {
      row.eachCell((cell) => {
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF8FAFC' },
        };
      });
    }

    const serialCell = row.getCell('serial_number');
    serialCell.font = { name: 'Consolas', size: 11, bold: true };
  });

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, scans.length + 1), column: 5 },
  };

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}
