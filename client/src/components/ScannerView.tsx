import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Camera,
  CameraOff,
  Flashlight,
  FlashlightOff,
  Keyboard,
  Plus,
  QrCode,
  ScanBarcode,
  ZoomIn,
  Check,
  X,
  ShieldCheck,
} from 'lucide-react';
import { ConsensusTracker, decodeVideoFrame, initBarcodeEngine, type ScanMode } from '../lib/barcode';
import {
  playAddedFeedback,
  playDuplicateFeedback,
  playErrorFeedback,
  unlockAudio,
} from '../lib/feedback';
import { api, ApiError, type ScanRecord, type ScanStats, type SheetsStatus } from '../lib/api';
import { FeedbackBanner, type ScanFeedbackState } from './FeedbackBanner';

interface ScannerViewProps {
  operatorName: string;
  soundEnabled: boolean;
  recentScans: ScanRecord[];
  stats: ScanStats;
  sheets: SheetsStatus | null;
  onScanChanged: (stats: ScanStats) => void;
  onRefreshRecent: () => void;
  onUnauthorized: () => void;
}

type WakeLockSentinelLike = { release: () => Promise<void> };

function describeCameraError(err: unknown): string {
  const name = (err as { name?: string })?.name;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera permission denied. Allow camera access for this site in browser settings, then tap Start again.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No rear camera found on this device.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Camera is busy — close other apps/tabs using the camera and try again.';
    default:
      return `Unable to start camera: ${(err as Error)?.message || String(err)}`;
  }
}

export function ScannerView({
  operatorName,
  soundEnabled,
  recentScans,
  stats,
  sheets,
  onScanChanged,
  onRefreshRecent,
  onUnauthorized,
}: ScannerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const trackerRef = useRef(new ConsensusTracker(2, 650, 1500));
  const submittingRef = useRef(false);
  const refreshTimersRef = useRef<number[]>([]);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [engineReady, setEngineReady] = useState(false);

  const [scanMode, setScanMode] = useState<ScanMode>('1d');
  const [confirmMode, setConfirmMode] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<string | null>(null);

  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [hwZoomRange, setHwZoomRange] = useState<{ min: number; max: number } | null>(null);

  const [manualInput, setManualInput] = useState('');
  const [showManual, setShowManual] = useState(false);

  const [feedback, setFeedback] = useState<ScanFeedbackState | null>(null);
  const [saving, setSaving] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [sessionCount, setSessionCount] = useState(0);

  const sheetsConfigured = Boolean(sheets?.configured);

  // Preload WASM barcode engine on mount
  useEffect(() => {
    let mounted = true;
    initBarcodeEngine()
      .then(() => mounted && setEngineReady(true))
      .catch((err) => {
        console.error('Failed to init zxing-wasm:', err);
        if (mounted) setCameraError('Failed to load barcode engine. Please reload the page.');
      });
    return () => {
      mounted = false;
      refreshTimersRef.current.forEach((t) => window.clearTimeout(t));
    };
  }, []);

  /** Re-fetch the recent list a few times so the "In Google Sheet" badge updates live. */
  const scheduleSyncRefresh = useCallback(() => {
    refreshTimersRef.current.forEach((t) => window.clearTimeout(t));
    refreshTimersRef.current = [1500, 4000, 9000].map((ms) =>
      window.setTimeout(() => onRefreshRecent(), ms)
    );
  }, [onRefreshRecent]);

  const submitSerial = useCallback(
    async (serial: string) => {
      if (submittingRef.current) return;
      const cleaned = serial.trim().toUpperCase();
      if (!cleaned) return;

      submittingRef.current = true;
      setSaving(true);
      try {
        const res = await api.submitScan(cleaned, operatorName);
        if (res.status === 'added') {
          playAddedFeedback(soundEnabled);
          setSessionCount((c) => c + 1);
          setFeedback({
            id: Date.now(),
            type: 'added',
            serial: res.scan.serial_number,
            title: 'Added ✓',
            detail: `${res.scan.scanned_at_local} • ${res.scan.scanned_by}`,
            scan: res.scan,
          });
          onScanChanged(res.stats);
          onRefreshRecent();
          if (sheetsConfigured) scheduleSyncRefresh();
        } else if (res.status === 'duplicate') {
          playDuplicateFeedback(soundEnabled);
          setFeedback({
            id: Date.now(),
            type: 'duplicate',
            serial: res.existing.serial_number,
            title: 'Not added — already scanned',
            detail: `First scanned ${res.existing.scanned_at_local} by ${res.existing.scanned_by}`,
          });
          onScanChanged(res.stats);
        } else {
          throw new ApiError(res.error || 'Could not save scan.', 400);
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onUnauthorized();
          return;
        }
        playErrorFeedback(soundEnabled);
        const status = err instanceof ApiError ? err.status : 0;
        setFeedback({
          id: Date.now(),
          type: 'error',
          serial: cleaned,
          title: 'Not added — error',
          detail: err instanceof Error ? err.message : 'Unknown error — NOT saved.',
          retryable: status === 0 || status >= 500,
        });
      } finally {
        submittingRef.current = false;
        setSaving(false);
        trackerRef.current.markHandled(cleaned);
      }
    },
    [operatorName, soundEnabled, sheetsConfigured, onScanChanged, onRefreshRecent, onUnauthorized, scheduleSyncRefresh]
  );

  // Keep the decode loop stable: it reads the latest callbacks/settings via refs
  const submitRef = useRef(submitSerial);
  const confirmModeRef = useRef(confirmMode);
  const pendingConfirmRef = useRef(pendingConfirm);
  const zoomRef = useRef({ zoom, hw: Boolean(hwZoomRange) });
  submitRef.current = submitSerial;
  confirmModeRef.current = confirmMode;
  pendingConfirmRef.current = pendingConfirm;
  zoomRef.current = { zoom, hw: Boolean(hwZoomRange) };

  const releaseWakeLock = useCallback(() => {
    void wakeLockRef.current?.release().catch(() => {});
    wakeLockRef.current = null;
  }, []);

  const requestWakeLock = useCallback(async () => {
    try {
      const wl = (navigator as Navigator & {
        wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> };
      }).wakeLock;
      if (wl) wakeLockRef.current = await wl.request('screen');
    } catch {
      // Not supported / denied — non-critical
    }
  }, []);

  const stopCamera = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    trackRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    releaseWakeLock();
    setCameraActive(false);
    setTorchOn(false);
    setTorchSupported(false);
    setHwZoomRange(null);
    setZoom(1);
  }, [releaseWakeLock]);

  const startCamera = useCallback(async () => {
    unlockAudio();
    setCameraError(null);

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setCameraError('Camera needs HTTPS. Open https://scan.gatewayelectronics.in instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });

      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      trackRef.current = track;

      const caps = (track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & {
        torch?: boolean;
        zoom?: { min: number; max: number };
        focusMode?: string[];
      };

      if (caps.focusMode?.includes('continuous')) {
        void track
          .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
          .catch(() => {});
      }

      setTorchSupported(Boolean(caps.torch));
      if (caps.zoom && caps.zoom.max > caps.zoom.min) {
        setHwZoomRange({ min: caps.zoom.min, max: Math.min(caps.zoom.max, 4) });
        setZoom(caps.zoom.min);
      } else {
        setHwZoomRange(null);
        setZoom(1);
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      trackerRef.current.reset();
      setCameraActive(true);
      void requestWakeLock();
    } catch (err) {
      stopCamera();
      setCameraError(describeCameraError(err));
    }
  }, [requestWakeLock, stopCamera]);

  // Stop camera on unmount, and when the app is backgrounded (iOS kills the stream anyway)
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden' && streamRef.current) stopCamera();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stopCamera();
    };
  }, [stopCamera]);

  // Continuous decode loop while camera is active
  useEffect(() => {
    if (!cameraActive || !engineReady) return;

    let cancelled = false;
    let timerId: number | null = null;

    const tick = async () => {
      if (cancelled) return;

      if (
        videoRef.current &&
        canvasRef.current &&
        !submittingRef.current &&
        !pendingConfirmRef.current
      ) {
        try {
          const z = zoomRef.current;
          const decoded = await decodeVideoFrame(
            videoRef.current,
            canvasRef.current,
            scanMode,
            z.hw ? 1 : z.zoom
          );
          if (decoded && !cancelled) {
            const confirmed = trackerRef.current.push(decoded.text);
            if (confirmed) {
              if (confirmModeRef.current) setPendingConfirm(confirmed);
              else void submitRef.current(confirmed);
            }
          }
        } catch {
          // Ignore transient frame decode errors
        }
      }

      if (!cancelled) timerId = window.setTimeout(tick, 90);
    };

    timerId = window.setTimeout(tick, 150);
    return () => {
      cancelled = true;
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [cameraActive, engineReady, scanMode]);

  async function toggleTorch() {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      // Some Android devices reject torch while refocusing
    }
  }

  async function handleZoomChange(newZoom: number) {
    setZoom(newZoom);
    const track = trackRef.current;
    if (track && hwZoomRange) {
      try {
        await track.applyConstraints({ advanced: [{ zoom: newZoom } as MediaTrackConstraintSet] });
      } catch {
        // ignore
      }
    }
  }

  async function handleUndo(scanId: number) {
    setUndoing(true);
    try {
      const res = await api.deleteScan(scanId);
      setSessionCount((c) => Math.max(0, c - 1));
      setFeedback({
        id: Date.now(),
        type: 'removed',
        serial: res.deleted.serial_number,
        title: 'Removed (undo)',
        detail: 'This serial was deleted and can be scanned again.',
      });
      onScanChanged(res.stats);
      onRefreshRecent();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onUnauthorized();
      setFeedback({
        id: Date.now(),
        type: 'error',
        serial: '',
        title: 'Undo failed',
        detail: err instanceof Error ? err.message : 'Could not undo scan.',
      });
    } finally {
      setUndoing(false);
    }
  }

  function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    unlockAudio();
    if (!manualInput.trim()) return;
    const val = manualInput;
    setManualInput('');
    void submitSerial(val);
  }

  function switchMode(mode: ScanMode) {
    setScanMode(mode);
    trackerRef.current.reset();
  }

  return (
    <div className="space-y-3.5 pb-8">
      <FeedbackBanner
        feedback={feedback}
        saving={saving}
        sheetsConfigured={sheetsConfigured}
        liveSyncStatus={
          feedback?.scan ? recentScans.find((r) => r.id === feedback.scan!.id)?.sync_status : undefined
        }
        onUndo={handleUndo}
        onRetry={(s) => void submitSerial(s)}
        undoing={undoing}
      />

      {/* Camera Viewport Card */}
      <div className="relative rounded-2xl overflow-hidden bg-slate-900 border border-slate-800 shadow-2xl">
        <div className="relative w-full aspect-[4/3] bg-black overflow-hidden">
          <video
            ref={videoRef}
            playsInline
            muted
            autoPlay
            className="w-full h-full object-cover transition-transform duration-150"
            style={!hwZoomRange && zoom > 1 ? { transform: `scale(${zoom})` } : undefined}
          />
          <canvas ref={canvasRef} className="hidden" />

          {/* Targeted Viewfinder Reticle */}
          {cameraActive && (
            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
              <div
                className={`relative border-2 rounded-xl shadow-[0_0_0_9999px_rgba(2,6,23,0.62)] transition-all duration-200 ${
                  saving ? 'border-sky-400' : 'border-emerald-400/90'
                } ${scanMode === '1d' ? 'w-[90%] h-[34%]' : 'w-[72%] h-[62%]'}`}
              >
                <span className="absolute -top-0.5 -left-0.5 w-5 h-5 border-t-4 border-l-4 border-emerald-400 rounded-tl-lg" />
                <span className="absolute -top-0.5 -right-0.5 w-5 h-5 border-t-4 border-r-4 border-emerald-400 rounded-tr-lg" />
                <span className="absolute -bottom-0.5 -left-0.5 w-5 h-5 border-b-4 border-l-4 border-emerald-400 rounded-bl-lg" />
                <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 border-b-4 border-r-4 border-emerald-400 rounded-br-lg" />

                {!saving && (
                  <div className="absolute inset-x-3 top-1/2 h-0.5 bg-emerald-400/90 shadow-[0_0_12px_#34d399] animate-scanline" />
                )}

                <span className="absolute -top-7 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] font-semibold tracking-wide uppercase px-2.5 py-0.5 rounded-full bg-slate-950/85 text-emerald-300 border border-emerald-500/30">
                  {saving ? 'Saving…' : scanMode === '1d' ? 'Fit S/N barcode inside' : 'Fit QR / DataMatrix inside'}
                </span>
              </div>
            </div>
          )}

          {/* Confirm-Before-Add overlay */}
          {pendingConfirm && (
            <div className="absolute inset-0 z-20 bg-slate-950/90 backdrop-blur-sm flex flex-col items-center justify-center p-5 text-center">
              <p className="text-xs font-semibold uppercase tracking-wider text-emerald-400">
                Is this the serial number?
              </p>
              <p className="font-mono text-2xl font-bold text-white mt-2 mb-5 break-all bg-slate-900 border border-slate-700 rounded-xl px-4 py-3 w-full">
                {pendingConfirm}
              </p>
              <div className="flex gap-3 w-full">
                <button
                  type="button"
                  onClick={() => {
                    trackerRef.current.markHandled(pendingConfirm);
                    setPendingConfirm(null);
                  }}
                  className="flex-1 flex items-center justify-center gap-2 py-3.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold cursor-pointer"
                >
                  <X className="w-5 h-5" /> Skip
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const val = pendingConfirm;
                    setPendingConfirm(null);
                    void submitSerial(val);
                  }}
                  className="flex-1 flex items-center justify-center gap-2 py-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold cursor-pointer"
                >
                  <Check className="w-5 h-5" /> Add
                </button>
              </div>
            </div>
          )}

          {/* Idle / Start Camera overlay */}
          {!cameraActive && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950/85">
              <button
                type="button"
                onClick={startCamera}
                disabled={!engineReady}
                className="flex items-center gap-2.5 px-6 py-4 rounded-2xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 disabled:bg-slate-700 disabled:text-slate-400 disabled:shadow-none text-slate-950 font-bold text-base shadow-xl shadow-emerald-500/20 transition cursor-pointer"
              >
                <Camera className="w-5 h-5" />
                {engineReady ? 'Start Scanning' : 'Loading scanner…'}
              </button>
              <p className="text-xs text-slate-400 mt-3 max-w-xs">
                Uses the rear camera. Reads SSD/HDD 1D barcodes, QR and DataMatrix.
              </p>
              {cameraError && (
                <p className="mt-3 text-xs text-red-200 bg-red-950/80 border border-red-800/70 rounded-xl px-3 py-2 max-w-xs">
                  {cameraError}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Camera toolbar */}
        <div className="p-3 bg-slate-900 border-t border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex rounded-xl bg-slate-950 p-1 border border-slate-800">
              <button
                type="button"
                onClick={() => switchMode('1d')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  scanMode === '1d' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <ScanBarcode className="w-3.5 h-3.5" /> Barcode
              </button>
              <button
                type="button"
                onClick={() => switchMode('2d')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  scanMode === '2d' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                }`}
              >
                <QrCode className="w-3.5 h-3.5" /> QR / 2D
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmMode((v) => !v)}
                title="Ask before adding (useful for labels with many barcodes)"
                className={`inline-flex items-center gap-1 px-3 py-2.5 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  confirmMode
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                {confirmMode ? 'Mode: Confirm' : 'Mode: Auto-add'}
              </button>

              {cameraActive && torchSupported && (
                <button
                  type="button"
                  onClick={toggleTorch}
                  className={`p-2.5 rounded-xl border transition cursor-pointer ${
                    torchOn ? 'bg-amber-400 text-slate-950 border-amber-300' : 'bg-slate-950 text-slate-300 border-slate-800'
                  }`}
                  aria-label="Toggle flashlight"
                >
                  {torchOn ? <Flashlight className="w-4 h-4" /> : <FlashlightOff className="w-4 h-4" />}
                </button>
              )}

              {cameraActive && (
                <button
                  type="button"
                  onClick={stopCamera}
                  className="p-2.5 rounded-xl bg-slate-950 text-slate-300 border border-slate-800 hover:text-red-300 transition cursor-pointer"
                  aria-label="Stop camera"
                >
                  <CameraOff className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {cameraActive && (
            <div className="flex items-center gap-2.5 px-1">
              <ZoomIn className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="range"
                min={hwZoomRange?.min ?? 1}
                max={hwZoomRange?.max ?? 3}
                step={0.1}
                value={zoom}
                onChange={(e) => void handleZoomChange(Number(e.target.value))}
                className="w-full accent-emerald-500 h-1.5 bg-slate-800 rounded-lg cursor-pointer"
                aria-label="Zoom"
              />
              <span className="text-xs font-mono text-slate-400 w-9 text-right">{zoom.toFixed(1)}x</span>
            </div>
          )}
        </div>
      </div>

      {/* Counters + manual entry */}
      <div className="grid grid-cols-4 gap-2">
        {[
          { label: 'Session', value: sessionCount, color: 'text-sky-300' },
          { label: 'Today', value: stats.today, color: 'text-white' },
          { label: 'Total', value: stats.total, color: 'text-emerald-400' },
        ].map((c) => (
          <div key={c.label} className="bg-slate-900 border border-slate-800 rounded-xl px-2 py-2 text-center">
            <p className="text-[10px] text-slate-400 uppercase tracking-wider">{c.label}</p>
            <p className={`text-lg font-bold tabular-nums ${c.color}`}>{c.value}</p>
          </div>
        ))}
        <button
          type="button"
          onClick={() => setShowManual((v) => !v)}
          className={`rounded-xl px-2 py-2 border flex flex-col items-center justify-center transition cursor-pointer ${
            showManual
              ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300'
              : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
          }`}
        >
          <Keyboard className="w-4 h-4 mb-0.5" />
          <span className="text-[10px] font-semibold uppercase tracking-wider">Type</span>
        </button>
      </div>

      {showManual && (
        <form onSubmit={handleManualSubmit} className="flex gap-2">
          <input
            type="text"
            autoFocus
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder="Type serial number…"
            autoCapitalize="characters"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="done"
            className="flex-1 min-w-0 bg-slate-900 border border-slate-700 focus:border-emerald-500 rounded-xl px-3.5 py-3 font-mono text-base text-white placeholder:text-slate-500 outline-none uppercase"
          />
          <button
            type="submit"
            disabled={!manualInput.trim() || saving}
            className="inline-flex items-center gap-1.5 px-4 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:bg-slate-700 disabled:text-slate-400 disabled:shadow-none text-slate-950 font-bold text-sm cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add
          </button>
        </form>
      )}

      {/* Recent scans */}
      {recentScans.length > 0 && (
        <div className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">Latest scans</span>
            {sheetsConfigured && (
              <span className={`text-[11px] ${stats.pendingSync + stats.failedSync === 0 ? 'text-emerald-400' : 'text-amber-300'}`}>
                {stats.pendingSync + stats.failedSync === 0
                  ? 'All in Google Sheet'
                  : `${stats.pendingSync + stats.failedSync} waiting for Sheet`}
              </span>
            )}
          </div>
          <ul className="divide-y divide-slate-800/70">
            {recentScans.slice(0, 5).map((item) => (
              <li key={item.id} className="px-4 py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold text-white truncate">{item.serial_number}</p>
                  <p className="text-[11px] text-slate-500">
                    {item.scanned_at_local} • {item.scanned_by}
                  </p>
                </div>
                <SyncPill status={item.sync_status} sheetsConfigured={sheetsConfigured} />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function SyncPill({
  status,
  sheetsConfigured,
}: {
  status: ScanRecord['sync_status'];
  sheetsConfigured: boolean;
}) {
  const cls =
    !sheetsConfigured || status === 'synced'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : status === 'failed'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-slate-800 text-slate-400 border-slate-700';
  const label = !sheetsConfigured ? 'Saved' : status === 'synced' ? 'In Sheet' : status === 'failed' ? 'Retrying' : 'Syncing';
  return (
    <span className={`shrink-0 text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full border ${cls}`}>
      {label}
    </span>
  );
}
