// Tributary: the Live section. Every stream being recorded plays muted on the
// wall; the one picked opens on the stage above it, which is the clip editor itself.
// Followed channels that are live and not recorded can be recorded from here,
// and so can any stream by its link.
import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import type HlsType from 'hls.js';
import { Alert, Box, Button, Chip, TextField, Typography } from '../ui';
import { ExternalLink, Radio as LiveIcon, VolumeX } from '../../lib/icons';
import { PlatformIcon } from '../shared/PlatformBadge';
import { formatBytes } from '../../utils/formatters';
import { serverErrorMessage } from '../../utils/requestError';
import ClipEditor from '../Clips/ClipEditor';
import { streamUrl } from '../Clips/clipsApi';
import { formatElapsed } from '../DownloadManager/LiveRecordings';
import { LiveChannel, LiveRecording, useLiveStatus } from './useLiveStatus';

const FROM_START_CAPTION: Record<string, string> = {
  capturing: 'Also downloading from the start',
  done: 'Downloaded from the start',
  failed: 'From the start not available',
};

const authHeaders = (token: string | null) => ({ headers: { 'x-access-token': token ?? '' } });

// The recording's preview, muted and at the live edge; its poster shows until the first seconds are ready
function PreviewVideo({ videoId, token, poster }: { videoId: number; token: string | null; poster?: string | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const src = `/api/live/${videoId}/preview/index.m3u8`;
    let cancelled = false;
    let hls: HlsType | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    void import('hls.js').then(({ default: Hls }) => {
      if (cancelled) return;
      if (Hls.isSupported()) {
        // A tile only shows the present: a short buffer keeps many of them light
        hls = new Hls({
          startPosition: -1,
          maxBufferLength: 10,
          xhrSetup: (xhr: XMLHttpRequest) => {
            if (token) xhr.setRequestHeader('x-access-token', token);
          },
        });
        // A recording that has only just started has no preview yet: ask again
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal && data.type === Hls.ErrorTypes.NETWORK_ERROR) retry = setTimeout(() => hls?.loadSource(src), 5000);
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = streamUrl(src, token);
      }
    });
    return () => {
      cancelled = true;
      clearTimeout(retry);
      hls?.destroy();
      video.removeAttribute('src');
      video.load();
    };
  }, [videoId, token]);
  return <video ref={ref} muted autoPlay playsInline poster={poster ?? undefined} className="block aspect-video w-full bg-black object-cover" />;
}

interface TileProps {
  recording: LiveRecording;
  now: number;
  token: string | null;
  onSelect: () => void;
}

function RecordingTile({ recording, now, token, onSelect }: TileProps) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-label={`Watch ${recording.channel.name}`}
      data-testid="live-tile"
      className={`group relative block w-full overflow-hidden rounded-md bg-black text-left outline-none focus-visible:ring-2 focus-visible:ring-primary`}
    >
      {recording.state !== 'recording'
        ? <img src={recording.thumbnailUrl ?? undefined} alt="" className="block aspect-video w-full bg-black object-cover" />
        : <PreviewVideo videoId={recording.videoId} token={token} poster={recording.thumbnailUrl} />}
      <span className="absolute left-2 top-2 flex items-center gap-1.5 rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">
        <span className="inline-block h-2 w-2 rounded-full bg-red-500" aria-hidden />
        {recording.state === 'saving' ? 'Saving' : formatElapsed(recording.recordingSince, now)}
        {recording.fromStart === 'capturing' && <span className="text-white/70">• from the start</span>}
      </span>
      <span className="absolute right-2 top-2 rounded bg-black/70 p-1 text-white/80" aria-hidden>
        <VolumeX size={14} />
      </span>
      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 to-transparent p-2 pt-6">
        <span className="flex items-center gap-1.5 text-sm font-medium text-white">
          <PlatformIcon platform={recording.channel.platform} size={14} />
          <span className="truncate">{recording.channel.name}</span>
        </span>
        <span className="block truncate text-xs text-white/70">{recording.title || 'Live stream'}</span>
      </span>
    </button>
  );
}

function LiveChannelCard({ entry, busy, onRecord }: { entry: LiveChannel; busy: boolean; onRecord: () => void }) {
  return (
    <Box className="overflow-hidden rounded-md bg-muted" data-testid="live-channel">
      <Box className="relative">
        <img src={entry.thumbnailUrl ?? undefined} alt="" className="block aspect-video w-full bg-black object-cover opacity-50" />
        <span className="absolute left-2 top-2">
          <Chip size="small" color="error" variant="outlined" label={entry.waiting ? 'Live, waiting for a free slot' : 'Live'} />
        </span>
        <Box className="absolute inset-0 flex items-center justify-center gap-2">
          <Button size="small" variant="contained" color="primary" startIcon={<LiveIcon size={14} />} disabled={busy} onClick={onRecord}>
            {busy ? 'Starting...' : 'Record'}
          </Button>
          {entry.url && (
            <Button asChild size="small" variant="outlined" color="inherit">
              <a href={entry.url} target="_blank" rel="noreferrer" aria-label={`Open ${entry.channel.name} on its site`}>
                <ExternalLink size={14} />
              </a>
            </Button>
          )}
        </Box>
      </Box>
      <Box className="p-2">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <PlatformIcon platform={entry.channel.platform} size={14} />
          <span className="truncate">{entry.channel.name}</span>
        </span>
        <span className="block truncate text-xs text-muted-foreground">{entry.title || 'Live stream'}</span>
      </Box>
    </Box>
  );
}

interface LivePageProps {
  token: string | null;
}

export default function LivePage({ token }: LivePageProps) {
  const { status, reload } = useLiveStatus(token, { refreshOnOpen: true });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [link, setLink] = useState('');
  // What is being started: 'link' for the pasted one, or a channel id
  const [starting, setStarting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const recordings = status?.recordings ?? [];
  const alsoLive = (status?.live ?? []).filter((entry) => !entry.recording);
  const selected = recordings.find((r) => r.videoId === selectedId) ?? null;
  const wall = recordings.filter((r) => r.videoId !== selectedId);

  const ticking = recordings.some((r) => r.state === 'recording');
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  const record = async (key: string, body: { url: string } | { channelId: string }) => {
    setStarting(key);
    setError(null);
    try {
      const response = await axios.post<{ videoId: number }>('/api/live/record', body, authHeaders(token));
      setSelectedId(response.data.videoId);
      if (key === 'link') setLink('');
      await reload();
    } catch (err) {
      setError(serverErrorMessage(err, 'Could not start the recording.'));
    } finally {
      setStarting(null);
    }
  };

  const stop = async (videoId: number) => {
    setConfirmStop(false);
    setError(null);
    try {
      await axios.post(`/api/live/${videoId}/stop`, null, authHeaders(token));
    } catch (err) {
      setError(serverErrorMessage(err, 'Could not stop the recording.'));
    }
    void reload();
  };

  const pick = (videoId: number) => {
    setConfirmStop(false);
    setSelectedId(videoId);
  };

  const pasted = link.trim();

  return (
    <Box className="flex flex-col gap-4" data-testid="live-page">
      <Box component="form" className="flex items-stretch gap-2" onSubmit={(e: React.FormEvent) => { e.preventDefault(); if (pasted && !starting) void record('link', { url: pasted }); }}>
        <TextField
          fullWidth
          variant="outlined"
          placeholder="Paste a stream or channel link to record it now"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          inputProps={{ 'aria-label': 'Stream or channel link' }}
        />
        <Button type="submit" variant="contained" color="primary" startIcon={<LiveIcon size={16} />} disabled={!pasted || starting !== null} sx={{ whiteSpace: 'nowrap' }}>
          {starting === 'link' ? 'Starting...' : 'Record'}
        </Button>
      </Box>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}

      {status && recordings.length === 0 && alsoLive.length === 0 && selectedId === null && (
        <Typography variant="body2" color="text.secondary" className="py-8 text-center">
          Nobody you follow is live right now. Paste a link above to record any stream.
        </Typography>
      )}

      {selectedId !== null && (
        <Box className="min-w-0">
          <Box className="mb-2 flex flex-wrap items-center gap-2">
            <Typography variant="caption" color="text.secondary" className="flex-1">
              {selected
                ? [
                  selected.state === 'saving' ? 'Saving' : `Recording ${formatElapsed(selected.recordingSince, now)}`,
                  selected.bytes > 0 ? formatBytes(selected.bytes) : '',
                  FROM_START_CAPTION[selected.fromStart ?? ''] ?? '',
                ].filter(Boolean).join(' • ')
                : 'Saved'}
            </Typography>
            {selected?.state === 'recording' && !confirmStop && (
              <Button size="small" variant="outlined" onClick={() => setConfirmStop(true)}>Stop</Button>
            )}
            <Button size="small" variant="outlined" color="inherit" onClick={() => { setConfirmStop(false); setSelectedId(null); }}>Back to the wall</Button>
          </Box>
          {selected && confirmStop && (
            <Alert
              severity="warning"
              className="mb-2"
              action={
                <Box className="flex gap-2">
                  <Button size="small" variant="contained" color="primary" onClick={() => setConfirmStop(false)}>Keep recording</Button>
                  <Button size="small" variant="outlined" color="warning" onClick={() => void stop(selected.videoId)}>Stop and save</Button>
                </Box>
              }
            >
              Stop recording this stream? What has been recorded is saved as the episode.
            </Alert>
          )}
          {/* Keyed: each stream gets its own player, marks and clip queue */}
          <ClipEditor key={selectedId} token={token} videoId={selectedId} />
        </Box>
      )}

      {/* The stage already plays the picked one, so the wall shows the others */}
      {wall.length > 0 && (
        <>
          <Typography variant="subtitle2" color="text.secondary">Recording now • {recordings.length}</Typography>
          <Box className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {wall.map((r) => (
              <RecordingTile key={r.videoId} recording={r} now={now} token={token} onSelect={() => pick(r.videoId)} />
            ))}
          </Box>
        </>
      )}
      {alsoLive.length > 0 && (
        <>
          <Typography variant="subtitle2" color="text.secondary">Also live • {alsoLive.length}</Typography>
          <Box className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {alsoLive.map((entry) => (
              <LiveChannelCard
                key={entry.channel.id}
                entry={entry}
                busy={starting === entry.channel.id}
                onRecord={() => void record(entry.channel.id, { channelId: entry.channel.id })}
              />
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}
