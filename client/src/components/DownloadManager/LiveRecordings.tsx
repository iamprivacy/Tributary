// Tributary: Downloads > Activity section for live streams being recorded.
// They run outside the download queue, so they get a section of their own.
import React, { useCallback, useContext, useEffect, useState } from 'react';
import axios from 'axios';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Grid, Typography } from '../ui';
import WebSocketContext, { CONNECTION_RESTORED } from '../../contexts/WebSocketContext';
import { formatBytes } from '../../utils/formatters';
import { Scissors as ClipIcon } from '../../lib/icons';
import { PlatformIcon } from '../shared/PlatformBadge';

const POLL_MS = 30000;

interface ChannelRef {
  id: string;
  name: string;
  platform: string | null;
}

interface Recording {
  videoId: number;
  title: string | null;
  channel: ChannelRef;
  state: 'recording' | 'saving';
  recordingSince: string | null;
  bytes: number;
}

interface LiveChannel {
  channel: ChannelRef;
  title: string | null;
  recording: boolean;
  waiting: boolean;
}

interface LiveStatus {
  recordings: Recording[];
  live: LiveChannel[];
}

// h:mm:ss
export const formatElapsed = (since: string | null, now: number): string => {
  const start = since ? new Date(since).getTime() : NaN;
  if (Number.isNaN(start)) return '';
  const seconds = Math.max(0, Math.floor((now - start) / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(seconds / 3600)}:${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
};

interface LiveRecordingsProps {
  token: string | null;
}

export default function LiveRecordings({ token }: LiveRecordingsProps) {
  const ws = useContext(WebSocketContext);
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const response = await axios.get<LiveStatus>('/api/live', { headers: { 'x-access-token': token } });
      setStatus(response.data);
    } catch {
      // The section stays as it was; the next poll or event tries again
    }
  }, [token]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  const subscribe = ws?.subscribe;
  const unsubscribe = ws?.unsubscribe;
  useEffect(() => {
    if (!subscribe || !unsubscribe) return;
    const updatedFilter = (m: { source?: string; type?: string }) =>
      (m.source === 'live' && m.type === 'recordingsUpdated') || m.type === CONNECTION_RESTORED;
    const progressFilter = (m: { source?: string; type?: string }) => m.source === 'live' && m.type === 'recordingProgress';
    const onUpdated = () => void load();
    const onProgress = (m: { payload: { videoId: number; state: Recording['state']; bytes: number } }) => {
      const { videoId, state, bytes } = m.payload;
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
  }, [subscribe, unsubscribe, load]);

  const recordings = status?.recordings ?? [];
  useEffect(() => {
    if (!recordings.some((r) => r.state === 'recording')) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [recordings]);

  const stop = async (videoId: number) => {
    setConfirmId(null);
    setError(null);
    try {
      await axios.post(`/api/live/${videoId}/stop`, null, { headers: { 'x-access-token': token ?? '' } });
    } catch (err) {
      const message = axios.isAxiosError(err) ? err.response?.data?.error : null;
      setError(message || 'Could not stop the recording');
    }
    void load();
  };

  const idle = (status?.live ?? []).filter((c) => !c.recording);
  if (!status || (recordings.length === 0 && idle.length === 0)) return null;

  return (
    <Grid item xs={12} className="px-4 pb-2" data-testid="live-recordings">
      <Typography variant="subtitle2" className="mb-2">Recording live</Typography>
      {error && (
        <Alert severity="error" className="mb-2" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {recordings.map((r) => (
        <Box key={r.videoId} className="pb-3" data-testid="live-recording">
          <Box className="flex items-center gap-2 min-w-0">
            <PlatformIcon platform={r.channel.platform} size={18} />
            <RouterLink to={`/channel/${r.channel.id}`} className="text-primary text-sm truncate hover:underline">
              {r.channel.name}
            </RouterLink>
            <Typography variant="body2" noWrap className="flex-1 min-w-0">{r.title || 'Live stream'}</Typography>
            <Button asChild size="small" variant="outlined" color="primary">
              <RouterLink to={`/clip/${r.videoId}`} aria-label={`Watch and clip ${r.title ?? 'this stream'}`} className="gap-1">
                <ClipIcon size={14} />
                Watch and clip
              </RouterLink>
            </Button>
            {r.state === 'recording' && confirmId !== r.videoId && (
              <Button size="small" variant="outlined" onClick={() => setConfirmId(r.videoId)}>Stop</Button>
            )}
          </Box>
          <Typography variant="caption" color="text.secondary">
            {[
              r.state === 'saving' ? 'Saving' : 'Recording',
              r.state === 'recording' ? formatElapsed(r.recordingSince, now) : '',
              r.bytes > 0 ? formatBytes(r.bytes) : '',
            ].filter(Boolean).join(' • ')}
          </Typography>
          {confirmId === r.videoId && (
            <Alert
              severity="warning"
              className="mt-2"
              action={
                <Box className="flex gap-2">
                  <Button size="small" variant="contained" color="primary" onClick={() => setConfirmId(null)}>Keep recording</Button>
                  <Button size="small" variant="outlined" color="warning" onClick={() => void stop(r.videoId)}>Stop and save</Button>
                </Box>
              }
            >
              Stop recording this stream? What has been recorded is saved as the episode.
            </Alert>
          )}
        </Box>
      ))}
      {idle.map((c) => (
        <Box key={c.channel.id} className="flex items-center gap-2 pb-2 min-w-0" data-testid="live-waiting">
          <PlatformIcon platform={c.channel.platform} size={18} />
          <RouterLink to={`/channel/${c.channel.id}`} className="text-primary text-sm truncate hover:underline">
            {c.channel.name}
          </RouterLink>
          <Typography variant="caption" color="text.secondary">
            {c.waiting ? 'Live, waiting for a free slot' : 'Live'}
          </Typography>
        </Box>
      ))}
    </Grid>
  );
}
