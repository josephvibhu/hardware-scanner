import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  XOctagon,
  AlertTriangle,
  Undo2,
  Cloud,
  CloudOff,
  Clock,
  RotateCcw,
  Trash2,
  Loader2,
} from 'lucide-react';
import type { ScanRecord, SyncStatus } from '../lib/api';

export interface ScanFeedbackState {
  id: number; // unique nonce so the flash animation replays on every scan
  type: 'added' | 'duplicate' | 'error' | 'removed';
  serial: string;
  title: string;
  detail?: string;
  scan?: ScanRecord;
  retryable?: boolean;
}

interface FeedbackBannerProps {
  feedback: ScanFeedbackState | null;
  saving: boolean;
  sheetsConfigured: boolean;
  liveSyncStatus?: SyncStatus;
  onUndo: (scanId: number) => void;
  onRetry: (serial: string) => void;
  undoing: boolean;
}

const UNDO_WINDOW_MS = 15_000;

const STYLES = {
  added: {
    card: 'bg-emerald-950/90 border-emerald-400 text-emerald-50',
    title: 'text-emerald-300',
    flash: 'bg-emerald-500',
  },
  duplicate: {
    card: 'bg-red-950/95 border-red-500 text-red-50',
    title: 'text-red-300',
    flash: 'bg-red-600',
  },
  error: {
    card: 'bg-red-950/95 border-red-500 text-red-50',
    title: 'text-red-300',
    flash: 'bg-red-600',
  },
  removed: {
    card: 'bg-slate-900 border-slate-500 text-slate-100',
    title: 'text-slate-300',
    flash: '',
  },
} as const;

export function FeedbackBanner({
  feedback,
  saving,
  sheetsConfigured,
  liveSyncStatus,
  onUndo,
  onRetry,
  undoing,
}: FeedbackBannerProps) {
  const [undoAvailable, setUndoAvailable] = useState(false);

  useEffect(() => {
    if (feedback?.type !== 'added') {
      setUndoAvailable(false);
      return;
    }
    setUndoAvailable(true);
    const t = window.setTimeout(() => setUndoAvailable(false), UNDO_WINDOW_MS);
    return () => window.clearTimeout(t);
  }, [feedback?.id, feedback?.type]);

  if (saving) {
    return (
      <div className="rounded-2xl border-2 border-sky-500/60 bg-sky-950/70 px-4 py-4 flex items-center gap-3">
        <Loader2 className="w-6 h-6 text-sky-300 animate-spin shrink-0" />
        <div>
          <p className="text-sm font-black uppercase tracking-wider text-sky-200">Saving…</p>
          <p className="text-xs text-sky-300/80">Hold on — waiting for server confirmation</p>
        </div>
      </div>
    );
  }

  if (!feedback) {
    return (
      <div className="rounded-2xl border border-slate-800 bg-slate-900/70 px-4 py-3.5 text-center">
        <p className="text-sm font-medium text-slate-300">
          Aim the box at the <span className="text-emerald-400 font-semibold">S/N barcode</span>
        </p>
        <p className="text-xs text-slate-500 mt-0.5">
          Green + beep = Added &nbsp;•&nbsp; Red + buzz = Not added
        </p>
      </div>
    );
  }

  const s = STYLES[feedback.type];
  const Icon =
    feedback.type === 'added'
      ? CheckCircle2
      : feedback.type === 'duplicate'
        ? XOctagon
        : feedback.type === 'removed'
          ? Trash2
          : AlertTriangle;

  const syncStatus = liveSyncStatus ?? feedback.scan?.sync_status;

  return (
    <>
      {s.flash && (
        <div
          key={feedback.id}
          className={`fixed inset-0 pointer-events-none z-50 animate-flash ${s.flash}`}
        />
      )}

      <div
        role="status"
        aria-live="assertive"
        className={`rounded-2xl border-2 px-4 py-3.5 shadow-xl ${s.card}`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <Icon className={`w-8 h-8 shrink-0 ${s.title}`} />

            <div className="min-w-0">
              <p className={`text-base font-black uppercase tracking-wide leading-tight ${s.title}`}>
                {feedback.title}
              </p>

              {feedback.serial && (
                <p className="font-mono text-lg font-bold tracking-wide text-white break-all mt-0.5">
                  {feedback.serial}
                </p>
              )}

              {feedback.detail && <p className="text-xs opacity-90 mt-0.5">{feedback.detail}</p>}

              {feedback.type === 'added' && sheetsConfigured && (
                <span className="inline-flex items-center gap-1 mt-1.5 text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-950/50 border border-emerald-400/30 text-emerald-200">
                  {syncStatus === 'synced' ? (
                    <>
                      <Cloud className="w-3 h-3" /> In Google Sheet
                    </>
                  ) : syncStatus === 'failed' ? (
                    <>
                      <CloudOff className="w-3 h-3 text-amber-300" />
                      <span className="text-amber-200">Saved — Sheet sync will retry</span>
                    </>
                  ) : (
                    <>
                      <Clock className="w-3 h-3" /> Saved — syncing to Sheet…
                    </>
                  )}
                </span>
              )}
            </div>
          </div>

          {feedback.type === 'added' && feedback.scan && undoAvailable && (
            <button
              type="button"
              disabled={undoing}
              onClick={() => onUndo(feedback.scan!.id)}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-950/60 hover:bg-slate-950 border border-emerald-400/40 text-xs font-semibold text-emerald-200 active:scale-95 transition cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
              {undoing ? '…' : 'Undo'}
            </button>
          )}

          {feedback.type === 'error' && feedback.retryable && feedback.serial && (
            <button
              type="button"
              onClick={() => onRetry(feedback.serial)}
              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold active:scale-95 transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Retry
            </button>
          )}
        </div>
      </div>
    </>
  );
}
