import { useState, useEffect, useCallback, useRef } from 'react';
import axios from 'axios';

const POLL_INTERVAL_MS = 2000;

export interface RefreshAllStatus {
  status: 'idle' | 'running' | 'complete' | 'cancelled' | 'failed';
  total?: number;
  done?: number;
  failed?: number;
  newVideos?: number;
  remaining?: number;
  // The run stopped because YouTube throttled a listing
  throttled?: boolean;
  current?: string[];
}

export function useRefreshAllChannels(token: string | null) {
  const [status, setStatus] = useState<RefreshAllStatus>({ status: 'idle' });
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const headers = { 'x-access-token': token || '' };

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const res = await axios.get<RefreshAllStatus>('/api/channels/refresh-all/status', { headers: { 'x-access-token': token } });
      setStatus(res.data);
    } catch {
      /* keep the last status; the next poll tries again */
    }
  }, [token]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (status.status !== 'running') return undefined;
    timer.current = setInterval(() => { void load(); }, POLL_INTERVAL_MS);
    return () => {
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
    };
  }, [status.status, load]);

  const start = useCallback(async () => {
    setError(null);
    try {
      const res = await axios.post<RefreshAllStatus>('/api/channels/refresh-all', null, { headers, validateStatus: (s) => s === 202 || s === 409 });
      setStatus(res.data);
    } catch {
      setError('Could not start the refresh.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const cancel = useCallback(async () => {
    try {
      await axios.post('/api/channels/refresh-all/cancel', null, { headers });
      await load();
    } catch {
      setError('Could not stop the refresh.');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, load]);

  return { status, error, start, cancel };
}
