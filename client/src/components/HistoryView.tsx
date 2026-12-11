import { useState } from 'react';
import {
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  Trash2,
  Copy,
  Check,
  Cloud,
  AlertCircle,
  Clock,
} from 'lucide-react';
import { api, type ScanRecord, type ScanStats, type SheetsStatus } from '../lib/api';
import { SyncPill } from './ScannerView';

interface HistoryViewProps {
  scans: ScanRecord[];
  stats: ScanStats;
  sheets: SheetsStatus | null;
  search: string;
  range: 'today' | '7d' | 'all';
  loading: boolean;
  onSearchChange: (val: string) => void;
  onRangeChange: (val: 'today' | '7d' | 'all') => void;
  onRefresh: () => void;
}

export function HistoryView({
  scans,
  stats,
  sheets,
  search,
  range,
  loading,
  onSearchChange,
  onRangeChange,
  onRefresh,
}: HistoryViewProps) {
  const [syncing, setSyncing] = useState(false);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  async function handleSyncNow() {
    setSyncing(true);
    setActionError(null);
    try {
      await api.triggerSync();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Sync failed');
    } finally {
      setSyncing(false);
      onRefresh();
    }
  }

  async function handleDelete(scan: ScanRecord) {
    if (!window.confirm(`Delete serial number "${scan.serial_number}"?\n\nIt will also be cleared from the Google Sheet.`)) return;
    setDeletingId(scan.id);
    setActionError(null);
    try {
      await api.deleteScan(scan.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Delete failed');
    } finally {
      setDeletingId(null);
      onRefresh();
    }
  }

  function handleCopy(scan: ScanRecord) {
    void navigator.clipboard?.writeText(scan.serial_number);
    setCopiedId(scan.id);
    window.setTimeout(() => setCopiedId(null), 1500);
  }

  const unsyncedCount = stats.pendingSync + stats.failedSync;

  return (
    <div className="space-y-4 pb-8">
      {/* Export & Google Sheets Action Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-sm font-bold text-white">Export & Sync</h2>
            <p className="text-xs text-slate-400">
              {stats.total} total scans • {stats.today} today
            </p>
          </div>

          <a
            href={api.getExportUrl(range, search)}
            className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/20 transition"
          >
            <Download className="w-4 h-4" />
            Download Excel (.xlsx)
          </a>
        </div>

        {/* Google Sheets Status Bar */}
        <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-xs">
            {sheets?.configured ? (
              unsyncedCount === 0 ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-300">
                  <Cloud className="w-4 h-4" /> Google Sheets live sync active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-amber-300">
                  <AlertCircle className="w-4 h-4" /> {unsyncedCount} scan(s) waiting to sync
                </span>
              )
            ) : (
              <span className="inline-flex items-center gap-1.5 text-slate-400">
                <Clock className="w-4 h-4" /> Google Sheets not configured (local DB + Excel active)
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {sheets?.configured && (
              <button
                type="button"
                onClick={handleSyncNow}
                disabled={syncing}
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                Sync Now
              </button>
            )}
            {sheets?.spreadsheetUrl && (
              <a
                href={sheets.spreadsheetUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-emerald-300"
              >
                Open Sheet <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>

        {sheets?.lastError && (
          <p className="text-[11px] text-red-300 bg-red-950/50 border border-red-900/60 rounded-lg px-3 py-2 break-words">
            Last sync error: {sheets.lastError}
          </p>
        )}
        {actionError && (
          <p className="text-[11px] text-red-300 bg-red-950/50 border border-red-900/60 rounded-lg px-3 py-2 break-words">
            {actionError}
          </p>
        )}
      </div>

      {/* Search & Date Filter */}
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search serial number..."
            className="w-full bg-slate-900 border border-slate-800 focus:border-emerald-500 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none"
          />
        </div>

        <div className="inline-flex rounded-xl bg-slate-900 p-1 border border-slate-800 self-start">
          {(['today', '7d', 'all'] as const).map((r) => (
            <button
              key={r}
              type="button"
              onClick={() => onRangeChange(r)}
              className={`px-3.5 py-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                range === r
                  ? 'bg-emerald-500 text-slate-950'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {r === 'today' ? 'Today' : r === '7d' ? '7 Days' : 'All'}
            </button>
          ))}
        </div>
      </div>

      {/* Scans List */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        {loading && scans.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading scans...</div>
        ) : scans.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No scanned serial numbers found.
          </div>
        ) : (
          <ul className="divide-y divide-slate-800/80">
            {scans.map((scan) => (
              <li
                key={scan.id}
                className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-800/30 transition"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="font-mono text-sm font-bold text-white break-all">
                      {scan.serial_number}
                    </p>
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {scan.scanned_at_local} • {scan.scanned_by}
                  </p>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <SyncPill status={scan.sync_status} sheetsConfigured={Boolean(sheets?.configured)} />

                  <button
                    type="button"
                    onClick={() => handleCopy(scan)}
                    className="p-2.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                    aria-label="Copy serial number"
                  >
                    {copiedId === scan.id ? (
                      <Check className="w-4 h-4 text-emerald-400" />
                    ) : (
                      <Copy className="w-4 h-4" />
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={deletingId === scan.id}
                    onClick={() => void handleDelete(scan)}
                    className="p-2.5 rounded-lg text-slate-400 hover:text-red-400 hover:bg-red-950/40 disabled:opacity-40 cursor-pointer"
                    aria-label="Delete scan"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {scans.length >= 500 && (
          <p className="px-4 py-2.5 text-[11px] text-slate-500 border-t border-slate-800">
            Showing latest 500. Use search or the Excel download for the full list.
          </p>
        )}
      </div>
    </div>
  );
}
