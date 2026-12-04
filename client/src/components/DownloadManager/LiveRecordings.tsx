// Tributary: Downloads > Activity section for live streams being recorded or watched.
// They run outside the download queue, so they get a section of their own.
import React, { useEffect, useState } from 'react';
import axios from 'axios';
import { Link as RouterLink } from 'react-router-dom';
import { Alert, Box, Button, Grid, Typography } from '../ui';
import { formatBytes } from '../../utils/formatters';
import { Scissors as ClipIcon } from '../../lib/icons';
import { PlatformIcon } from '../shared/PlatformBadge';
import { useLiveStatus } from '../Live/useLiveStatus';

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
  const { status, reload: load } = useLiveStatus(token);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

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
      <Box className="mb-2 flex items-center gap-2">
        <Typography variant="subtitle2" className="flex-1">Recording live</Typography>
        <RouterLink to="/live" className="text-primary text-sm hover:underline">Open Live</RouterLink>
      </Box>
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
            {(r.state === 'recording' || (r.watch && r.state === 'ended')) && confirmId !== r.videoId && (
              <Button size="small" variant="outlined" onClick={() => setConfirmId(r.videoId)}>Stop</Button>
            )}
          </Box>
          <Typography variant="caption" color="text.secondary">
            {[
              { saving: 'Saving', ended: 'The stream ended', stopping: 'Stopping', recording: r.watch ? 'Watching' : 'Recording' }[r.state],
              r.state === 'recording' ? formatElapsed(r.recordingSince, now) : '',
              r.bytes > 0 ? formatBytes(r.bytes) : '',
              r.watch ? 'not saved' : '',
            ].filter(Boolean).join(' • ')}
          </Typography>
          {confirmId === r.videoId && (
            <Alert
              severity="warning"
              className="mt-2"
              action={
                <Box className="flex gap-2">
                  <Button size="small" variant="contained" color="primary" onClick={() => setConfirmId(null)}>{r.watch ? 'Keep watching' : 'Keep recording'}</Button>
                  <Button size="small" variant="outlined" color="warning" onClick={() => void stop(r.videoId)}>{r.watch ? 'Stop watching' : 'Stop and save'}</Button>
                </Box>
              }
            >
              {r.watch
                ? 'Stop watching this stream? Nothing is saved. Open Live to keep it as a recording instead.'
                : 'Stop recording this stream? What has been recorded is saved as the episode.'}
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
