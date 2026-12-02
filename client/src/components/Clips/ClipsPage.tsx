// Tributary: Videos > Clips, at /clips: every clip Tributary has cut,
// newest first. ?channel_id= shows one channel's, as its channel page links.

import React, { useCallback, useContext, useEffect, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Scissors as ClipIcon } from '../../lib/icons';
import { Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Typography } from '../ui';
import WebSocketContext from '../../contexts/WebSocketContext';
import { errorText, listClips, type Clip } from './clipsApi';
import ClipList from './ClipList';

const PAGE_SIZE = 50;
const POLL_MS = 4000;

interface ClipsPageProps {
  token: string | null;
}

export default function ClipsPage({ token }: ClipsPageProps) {
  const ws = useContext(WebSocketContext);
  const subscribe = ws?.subscribe;
  const unsubscribe = ws?.unsubscribe;
  const [params, setParams] = useSearchParams();
  // Channel ids are strings here (UC..., rumble-...)
  const channelId = params.get('channel_id') || undefined;
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [total, setTotal] = useState(0);
  const [shown, setShown] = useState(PAGE_SIZE);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!token) return;
    try {
      const page = await listClips(token, { channel_id: channelId, limit: shown });
      setClips(page.clips);
      setTotal(page.total);
      setError(null);
    } catch (err) {
      setError(errorText(err, 'Could not load the clips'));
    }
  }, [token, channelId, shown]);

  useEffect(() => {
    void load();
  }, [load]);

  const making = (clips ?? []).some((clip) => clip.status === 'making');
  useEffect(() => {
    if (!making) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [making, load]);

  useEffect(() => {
    if (!subscribe || !unsubscribe) return;
    const filter = (message: { destination?: string; source?: string; type?: string }) =>
      message.destination === 'broadcast' && message.source === 'clips' && message.type === 'clipsUpdated';
    const onClips = () => void load();
    subscribe(filter, onClips);
    return () => unsubscribe(onClips);
  }, [subscribe, unsubscribe, load]);

  const channelName = channelId !== undefined ? clips?.find((clip) => clip.channelId === channelId)?.channelName : null;

  return (
    <Card elevation={8} style={{ marginBottom: 16 }}>
      <CardContent>
        <Box className="flex items-center gap-2 mb-1">
          <ClipIcon size={22} className="text-primary" />
          <Typography variant="h6" component="h2">
            Clips
          </Typography>
          {clips && (
            <Typography variant="body2" color="text.secondary">
              {total}
            </Typography>
          )}
        </Box>
        <Typography variant="body2" color="text.secondary" className="mb-3">
          Ranges of streams and videos saved as their own files, in the Other folder of each channel's show folder,
          where Plex lists them as extras of the show rather than as episodes. Open a video or a recording and choose
          Clip to make one.
        </Typography>
        {channelId !== undefined && (
          <Box className="mb-3">
            <Chip
              label={`Channel: ${channelName ?? channelId}`}
              onDelete={() => {
                const next = new URLSearchParams(params);
                next.delete('channel_id');
                setParams(next);
              }}
            />
          </Box>
        )}
        {error && (
          <Alert severity="error" className="mb-2">
            {error}
          </Alert>
        )}
        {!clips && !error && (
          <Box className="flex justify-center py-10">
            <CircularProgress />
          </Box>
        )}
        {clips && (
          <ClipList
            token={token}
            clips={clips}
            showSource
            onDeleted={(id) => {
              setClips((previous) => (previous ?? []).filter((clip) => clip.id !== id));
              setTotal((previous) => Math.max(0, previous - 1));
            }}
            emptyText="No clips yet. Use Watch and clip on a recording (Downloads), or Clip on a downloaded video."
          />
        )}
        {clips && clips.length < total && (
          <Box className="flex justify-center mt-3">
            <Button variant="outlined" onClick={() => setShown((previous) => previous + PAGE_SIZE)}>
              Show more
            </Button>
          </Box>
        )}
        <Typography variant="caption" color="text.secondary" component="p" className="mt-4">
          Recordings being made are under{' '}
          <RouterLink to="/downloads" className="text-primary hover:underline">
            Downloads
          </RouterLink>
          .
        </Typography>
      </CardContent>
    </Card>
  );
}
