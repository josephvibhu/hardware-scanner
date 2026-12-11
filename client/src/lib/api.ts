export type SyncStatus = 'pending' | 'synced' | 'failed';

export interface ScanRecord {
  id: number;
  serial_number: string;
  scanned_at: string;
  scanned_at_local: string;
  scanned_by: string;
  sync_status: SyncStatus;
  sync_error: string | null;
  sheet_row_number: number | null;
}

export interface ScanStats {
  total: number;
  today: number;
  pendingSync: number;
  failedSync: number;
}

export interface SheetsStatus {
  configured: boolean;
  spreadsheetUrl: string | null;
  tabName: string;
  lastError: string | null;
  lastSyncAt: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  defaultOperator: string;
  sheets?: SheetsStatus;
}

export type SubmitScanResponse =
  | {
      status: 'added';
      message: string;
      scan: ScanRecord;
      stats: ScanStats;
    }
  | {
      status: 'duplicate';
      message: string;
      existing: ScanRecord;
      stats: ScanStats;
    }
  | {
      status: 'error';
      error: string;
    };

export class ApiError extends Error {
  constructor(message: string, public status: number, public data?: unknown) {
    super(message);
  }
}

const REQUEST_TIMEOUT_MS = 12_000;

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      credentials: 'include',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new ApiError('Server did not respond in time — NOT saved. Tap Retry.', 0);
    }
    throw new ApiError('No connection to server — NOT saved. Check Wi-Fi/data and tap Retry.', 0);
  } finally {
    window.clearTimeout(timer);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok && res.status !== 409) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data);
  }

  return data as T;
}

export const api = {
  getMe: () => apiFetch<AuthMeResponse>('/api/auth/me'),

  login: (pin: string) =>
    apiFetch<{ ok: boolean; defaultOperator: string; sheets: SheetsStatus }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    }),

  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  submitScan: (serial_number: string, scanned_by: string) =>
    apiFetch<SubmitScanResponse>('/api/scans', {
      method: 'POST',
      body: JSON.stringify({ serial_number, scanned_by }),
    }),

  listScans: (params: { search?: string; range?: 'today' | '7d' | 'all'; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (params.search) qs.set('search', params.search);
    if (params.range) qs.set('range', params.range);
    if (params.limit) qs.set('limit', String(params.limit));
    return apiFetch<{ scans: ScanRecord[]; stats: ScanStats; sheets: SheetsStatus }>(
      `/api/scans?${qs.toString()}`
    );
  },

  deleteScan: (id: number) =>
    apiFetch<{ ok: boolean; deleted: ScanRecord; stats: ScanStats }>(`/api/scans/${id}`, {
      method: 'DELETE',
    }),

  triggerSync: () =>
    apiFetch<{
      ok: boolean;
      synced: number;
      failed: number;
      stats: ScanStats;
      sheets: SheetsStatus;
    }>('/api/scans/sync', { method: 'POST' }),

  getExportUrl: (range: 'today' | '7d' | 'all', search?: string) => {
    const qs = new URLSearchParams({ range });
    if (search) qs.set('search', search);
    return `/api/scans/export.xlsx?${qs.toString()}`;
  },
};
