import { useEffect, useState, useCallback } from 'react';
import {
  ScanBarcode,
  ListChecks,
  Volume2,
  VolumeX,
  LogOut,
  User,
} from 'lucide-react';
import { api, type ScanRecord, type ScanStats, type SheetsStatus } from './lib/api';
import { LoginView } from './components/LoginView';
import { ScannerView } from './components/ScannerView';
import { HistoryView } from './components/HistoryView';

const OPERATOR_STORAGE_KEY = 'hw_scanner_operator';
const SOUND_STORAGE_KEY = 'hw_scanner_sound';

export function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);

  const [tab, setTab] = useState<'scan' | 'history'>('scan');
  const [operatorName, setOperatorName] = useState(
    () => localStorage.getItem(OPERATOR_STORAGE_KEY) || 'Admin'
  );
  const [editingOperator, setEditingOperator] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(
    () => localStorage.getItem(SOUND_STORAGE_KEY) !== 'false'
  );

  const [scans, setScans] = useState<ScanRecord[]>([]);
  const [recent, setRecent] = useState<ScanRecord[]>([]);
  const [stats, setStats] = useState<ScanStats>({
    total: 0,
    today: 0,
    pendingSync: 0,
    failedSync: 0,
  });
  const [sheets, setSheets] = useState<SheetsStatus | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [range, setRange] = useState<'today' | '7d' | 'all'>('all');
  const [loadingList, setLoadingList] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(t);
  }, [search]);

  const handleUnauthorized = useCallback(() => setAuthenticated(false), []);

  const loadRecent = useCallback(async () => {
    try {
      const data = await api.listScans({ range: 'all', limit: 5 });
      setRecent(data.scans);
      setStats(data.stats);
      setSheets(data.sheets);
    } catch (err) {
      if ((err as { status?: number }).status === 401) handleUnauthorized();
    }
  }, [handleUnauthorized]);

  const loadScans = useCallback(async () => {
    setLoadingList(true);
    try {
      const data = await api.listScans({ search: debouncedSearch, range, limit: 500 });
      setScans(data.scans);
      setStats(data.stats);
      setSheets(data.sheets);
    } catch (err) {
      if ((err as { status?: number }).status === 401) handleUnauthorized();
    } finally {
      setLoadingList(false);
    }
  }, [debouncedSearch, range, handleUnauthorized]);

  useEffect(() => {
    api
      .getMe()
      .then((res) => {
        setAuthenticated(res.authenticated);
        if (!localStorage.getItem(OPERATOR_STORAGE_KEY) && res.defaultOperator) {
          setOperatorName(res.defaultOperator);
        }
        if (res.sheets) setSheets(res.sheets);
      })
      .catch(() => setAuthenticated(false))
      .finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    if (authenticated) void loadRecent();
  }, [authenticated, loadRecent]);

  useEffect(() => {
    if (authenticated && tab === 'history') void loadScans();
  }, [authenticated, tab, loadScans]);

  function toggleSound() {
    setSoundEnabled((prev) => {
      const next = !prev;
      localStorage.setItem(SOUND_STORAGE_KEY, String(next));
      return next;
    });
  }

  function saveOperator(name: string) {
    const cleaned = name.trim() || 'Admin';
    setOperatorName(cleaned);
    localStorage.setItem(OPERATOR_STORAGE_KEY, cleaned);
    setEditingOperator(false);
  }

  async function handleLogout() {
    await api.logout().catch(() => {});
    setAuthenticated(false);
  }

  if (!authChecked) {
    return (
      <div className="min-h-dvh bg-slate-950 flex items-center justify-center text-slate-400 text-sm">
        Loading...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <LoginView
        onSuccess={(defaultOp) => {
          if (!localStorage.getItem(OPERATOR_STORAGE_KEY) && defaultOp) {
            setOperatorName(defaultOp);
          }
          setAuthenticated(true);
        }}
      />
    );
  }

  return (
    <div className="min-h-dvh bg-slate-950 text-slate-50 flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-slate-950/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-xl mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
              <ScanBarcode className="w-5 h-5 text-emerald-400" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm font-bold text-white leading-tight truncate">
                Gateway Scanner
              </h1>
              <p className="text-[10px] text-slate-400 leading-tight truncate">
                scan.gatewayelectronics.in
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {editingOperator ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  saveOperator(operatorName);
                }}
                className="flex items-center"
              >
                <input
                  type="text"
                  autoFocus
                  value={operatorName}
                  onChange={(e) => setOperatorName(e.target.value)}
                  onBlur={() => saveOperator(operatorName)}
                  className="w-24 bg-slate-900 border border-emerald-500 rounded-lg px-2 py-1 text-xs text-white outline-none"
                />
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setEditingOperator(true)}
                title="Change 'Scanned By' name"
                className="inline-flex items-center gap-1 px-3 py-2.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 hover:border-slate-700 cursor-pointer"
              >
                <User className="w-3.5 h-3.5 text-emerald-400" />
                <span className="max-w-[76px] truncate">{operatorName}</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleSound}
              aria-label="Toggle sound alerts"
              className={`p-2.5 rounded-lg border cursor-pointer ${
                soundEnabled
                  ? 'bg-slate-900 border-slate-800 text-emerald-400'
                  : 'bg-slate-900 border-slate-800 text-slate-500'
              }`}
            >
              {soundEnabled ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={handleLogout}
              aria-label="Logout"
              className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-red-300 cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="max-w-xl mx-auto px-4 pb-2.5 flex gap-2">
          <button
            type="button"
            onClick={() => setTab('scan')}
            className={`flex-1 inline-flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === 'scan'
                ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            <ScanBarcode className="w-4 h-4" />
            Scanner
          </button>
          <button
            type="button"
            onClick={() => setTab('history')}
            className={`flex-1 inline-flex items-center justify-center gap-2 py-3 rounded-xl text-xs font-bold transition cursor-pointer ${
              tab === 'history'
                ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
            }`}
          >
            <ListChecks className="w-4 h-4" />
            History & Export ({stats.total})
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-xl w-full mx-auto px-4 pt-4">
        {tab === 'scan' ? (
          <ScannerView
            operatorName={operatorName}
            soundEnabled={soundEnabled}
            recentScans={recent}
            stats={stats}
            sheets={sheets}
            onScanChanged={setStats}
            onRefreshRecent={loadRecent}
            onUnauthorized={handleUnauthorized}
          />
        ) : (
          <HistoryView
            scans={scans}
            stats={stats}
            sheets={sheets}
            search={search}
            range={range}
            loading={loadingList}
            onSearchChange={setSearch}
            onRangeChange={setRange}
            onRefresh={() => {
              void loadScans();
              void loadRecent();
            }}
          />
        )}
      </main>
    </div>
  );
}

export default App;
