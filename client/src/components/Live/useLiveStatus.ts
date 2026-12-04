// Tributary: what is being recorded or watched and which followed channels are live.
// Fetched, polled, and fetched again whenever the server says it changed.
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import WebSocketContext, { CONNECTION_RESTORED } from '../../contexts/WebSocketContext';

const POLL_MS = 30000;

export interface LiveChannelRef {
  id: string;
  name: string;
  platform: string | null;
}

export interface LiveRecording {
  videoId: number;
  title: string | null;
  thumbnailUrl?: string | null;
  channel: LiveChannelRef;
  // ended: a watched stream that is over, held until it is kept or stopped; stopping: a watch being thrown away
  state: 'recording' | 'saving' | 'ended' | 'stopping';
  // Watched, not recorded: nothing of it is saved unless it is kept
  watch?: boolean;
  recordingSince: string | null;
  bytes: number;
  // Also being downloaded from the stream's start, or that download failed
  fromStart?: 'capturing' | 'done' | 'failed' | null;
}

export interface LiveChannel {
  channel: LiveChannelRef;
  title: string | null;
  startedAt?: string | null;
  url?: string | null;
  thumbnailUrl?: string | null;
  recording: boolean;
  waiting: boolean;
}

export interface LiveStatus {
  recordings: LiveRecording[];
  live: LiveChannel[];
}

/** How many channels are on air: the followed ones that are live, and any other being recorded. */
export const liveChannelCount = (status: LiveStatus | null): number => {
  if (!status) return 0;
  const ids = new Set(status.live.map((entry) => entry.channel.id));
  for (const recording of status.recordings) {
    if (recording.state === 'recording') ids.add(recording.channel.id);
  }
  return ids.size;
};

/**
 * @param refreshOnOpen - the first fetch also asks the server to check who is live now
 * @param showsWatches - this page shows the watched streams: each fetch tells the server
 *   they are still being looked at (a watch nobody looks at stops by itself)
 */
export function useLiveStatus(token: string | null, { refreshOnOpen = false, showsWatches = false } = {}) {
  const ws = useContext(WebSocketContext);
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const askRefresh = useRef(refreshOnOpen);

  const reload = useCallback(async () => {
    if (!token) return;
    const asks = [askRefresh.current ? 'refresh=1' : '', showsWatches ? 'seen=1' : ''].filter(Boolean).join('&');
    const url = asks ? `/api/live?${asks}` : '/api/live';
    askRefresh.current = false;
    try {
      const { data } = await axios.get<LiveStatus>(url, { headers: { 'x-access-token': token } });
      // The whole app's menu reads this: anything but the status (a proxy's error page) is left out
      if (data && Array.isArray(data.recordings) && Array.isArray(data.live)) setStatus(data);
    } catch {
      // The status stays as it was; the next poll or event tries again
    }
  }, [token, showsWatches]);

  useEffect(() => {
    void reload();
    const timer = setInterval(() => void reload(), POLL_MS);
    return () => clearInterval(timer);
  }, [reload]);

  const subscribe = ws?.subscribe;
  const unsubscribe = ws?.unsubscribe;
  useEffect(() => {
    if (!subscribe || !unsubscribe) return;
    const updatedFilter = (m: { source?: string; type?: string }) =>
      (m.source === 'live' && m.type === 'recordingsUpdated') || m.type === CONNECTION_RESTORED;
    const progressFilter = (m: { source?: string; type?: string }) => m.source === 'live' && m.type === 'recordingProgress';
    const onUpdated = () => void reload();
    // Subscribers are handed the message's payload, not the message
    const onProgress = (payload?: { videoId: number; state: string; bytes: number }) => {
      if (!payload) return;
      const { videoId, state, bytes } = payload;
      setStatus((prev) =>
        prev && {
          ...prev,
          recordings: prev.recordings.map((r) => (r.videoId === videoId ? { ...r, state: state === 'saving' ? 'saving' : r.state, bytes } : r)),
        }
      );
    };
    subscribe(updatedFilter, onUpdated);
    subscribe(progressFilter, onProgress);
    return () => {
      unsubscribe(onUpdated);
      unsubscribe(onProgress);
    };
  }, [subscribe, unsubscribe, reload]);

  return { status, reload };
}
