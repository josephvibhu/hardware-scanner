import React, { useState } from 'react';
import { Lock, ScanBarcode, AlertCircle } from 'lucide-react';
import { api } from '../lib/api';
import { unlockAudio } from '../lib/feedback';

interface LoginViewProps {
  onSuccess: (defaultOperator: string) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    unlockAudio();
    if (!pin.trim()) return;

    setLoading(true);
    setError(null);
    try {
      const res = await api.login(pin);
      onSuccess(res.defaultOperator);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
      setPin('');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-dvh bg-slate-950 flex flex-col items-center justify-center px-5 py-8">
      <div className="w-full max-w-sm bg-slate-900/90 border border-slate-800 rounded-2xl p-6 shadow-2xl">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mb-3">
            <ScanBarcode className="w-8 h-8 text-emerald-400" />
          </div>
          <h1 className="text-xl font-bold tracking-tight text-white">
            Gateway Hardware Scanner
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            scan.gatewayelectronics.in
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="pin-input"
              className="block text-xs font-medium text-slate-300 uppercase tracking-wider mb-2"
            >
              Access PIN / Password
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="pin-input"
                type="password"
                autoFocus
                autoComplete="current-password"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="Enter PIN"
                className="w-full bg-slate-950 border border-slate-700 focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 rounded-xl pl-10 pr-4 py-3.5 text-base text-white placeholder:text-slate-600 outline-none transition"
              />
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 text-sm text-red-300 bg-red-950/60 border border-red-800/70 rounded-xl px-3.5 py-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-400" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !pin.trim()}
            className="w-full bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 disabled:bg-slate-700 disabled:text-slate-400 disabled:shadow-none text-slate-950 font-bold py-3.5 rounded-xl text-base transition shadow-lg shadow-emerald-500/20 cursor-pointer"
          >
            {loading ? 'Signing in...' : 'Unlock Scanner'}
          </button>
        </form>
      </div>
    </div>
  );
}
