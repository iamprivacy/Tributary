// Tributary: the Live section. Every stream being recorded or watched plays
// muted on the wall; the one picked opens on the stage above it, which is the
// clip editor itself. Followed channels that are live can be watched or
// recorded from here, and so can any stream by its link. A watch saves nothing
// unless it is kept; it stops by itself when no page shows it for a while.
import React, { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import type HlsType from 'hls.js';
import { Alert, Box, Button, Chip, TextField, Typography } from '../ui';
import { ExternalLink, Eye, Radio as LiveIcon, VolumeX } from '../../lib/icons';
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

type StartMode = 'watch' | 'record';

// What a watch or a recording is doing, for its tile and the stage
const stateLabel = (recording: LiveRecording, now: number): string => {
  if (recording.state === 'saving') return 'Saving';
  if (recording.state === 'ended') return 'The stream ended';
  if (recording.state === 'stopping') return 'Stopping';
  return `${recording.watch ? 'Watching' : 'Recording'} ${formatElapsed(recording.recordingSince, now)}`;
};

// A tile whose stream this browser cannot decode (HEVC, AV1 or VP9 on some browsers) shows a small
// quality made on the server instead
const TILE_FALLBACK_HEIGHT = 480;

// The recording's preview, muted and at the live edge; its poster shows until the first seconds are ready
function PreviewVideo({ videoId, token, poster }: { videoId: number; token: string | null; poster?: string | null }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [codecRefused, setCodecRefused] = useState(false);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const src = codecRefused
      ? `/api/live/${videoId}/preview/q/${TILE_FALLBACK_HEIGHT}/index.m3u8`
      : `/api/live/${videoId}/preview/index.m3u8`;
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
          else if (data.fatal && !codecRefused && /codec/i.test(data.details)) setCodecRefused(true);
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
  }, [videoId, token, codecRefused]);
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
        {recording.watch
          ? <Eye size={12} aria-hidden />
          : <span className="inline-block h-2 w-2 rounded-full bg-red-500" aria-hidden />}
        {recording.state === 'recording' && !recording.watch ? formatElapsed(recording.recordingSince, now) : stateLabel(recording, now)}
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

interface LiveChannelCardProps {
  entry: LiveChannel;
  // Which of its two buttons was pressed and has not answered yet
  busy: StartMode | null;
  // Another stream is starting: one at a time
  disabled: boolean;
  onStart: (mode: StartMode) => void;
}

function LiveChannelCard({ entry, busy, disabled, onStart }: LiveChannelCardProps) {
  return (
    <Box className="overflow-hidden rounded-md bg-muted" data-testid="live-channel">
      <Box className="relative">
        <img src={entry.thumbnailUrl ?? undefined} alt="" className="block aspect-video w-full bg-black object-cover opacity-50" />
        <span className="absolute left-2 top-2">
          <Chip size="small" color="error" variant="outlined" label={entry.waiting ? 'Live, waiting for a free slot' : 'Live'} />
        </span>
        <Box className="absolute inset-0 flex items-center justify-center gap-2">
          <Button size="small" variant="contained" color="inherit" startIcon={<Eye size={14} />} disabled={disabled} onClick={() => onStart('watch')}>
            {busy === 'watch' ? 'Starting...' : 'Watch'}
          </Button>
          <Button size="small" variant="contained" color="primary" startIcon={<LiveIcon size={14} />} disabled={disabled} onClick={() => onStart('record')}>
            {busy === 'record' ? 'Starting...' : 'Record'}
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
  const { status, reload } = useLiveStatus(token, { refreshOnOpen: true, showsWatches: true });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [link, setLink] = useState('');
  // What is being started, and how: 'link' for the pasted one, or a channel id
  const [starting, setStarting] = useState<{ key: string; mode: StartMode } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const [keeping, setKeeping] = useState(false);
  // The picked watch, to tell "it was thrown away" from "it was saved" once it is gone
  const watchedId = useRef<number | null>(null);
  // Counts a held watch going on again: its player ended with the stream and needs a fresh start
  const [resumes, setResumes] = useState(0);
  const lastState = useRef<string | null>(null);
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

  const selectedWatch = selected ? Boolean(selected.watch) : null;
  const selectedState = selected?.state ?? null;
  useEffect(() => {
    if (selectedWatch !== null) {
      watchedId.current = selectedWatch ? selectedId : null;
      if (lastState.current === 'ended' && selectedState === 'recording') setResumes((n) => n + 1);
      lastState.current = selectedState;
      return;
    }
    lastState.current = null;
    // A watch that is gone was thrown away (stopped, or left alone too long): there is nothing to show
    if (selectedId !== null && watchedId.current === selectedId) {
      watchedId.current = null;
      setSelectedId(null);
      setConfirmStop(false);
      setNotice('Stopped watching. Nothing was saved.');
    }
  }, [selectedId, selectedWatch, selectedState]);

  const start = async (key: string, mode: StartMode, body: { url: string } | { channelId: string }) => {
    setStarting({ key, mode });
    setError(null);
    setNotice(null);
    try {
      const response = await axios.post<{ videoId: number }>(`/api/live/${mode}`, body, authHeaders(token));
      setConfirmStop(false);
      setSelectedId(response.data.videoId);
      if (key === 'link') setLink('');
      await reload();
    } catch (err) {
      setError(serverErrorMessage(err, mode === 'watch' ? 'Could not start watching.' : 'Could not start the recording.'));
    } finally {
      setStarting(null);
    }
  };

  const stop = async (videoId: number, watch: boolean) => {
    setConfirmStop(false);
    setError(null);
    try {
      await axios.post(`/api/live/${videoId}/stop`, null, authHeaders(token));
    } catch (err) {
      setError(serverErrorMessage(err, watch ? 'Could not stop watching.' : 'Could not stop the recording.'));
    }
    void reload();
  };

  const keep = async (videoId: number) => {
    setKeeping(true);
    setConfirmStop(false);
    setError(null);
    try {
      await axios.post(`/api/live/${videoId}/keep`, null, authHeaders(token));
    } catch (err) {
      setError(serverErrorMessage(err, 'Could not keep this stream.'));
    }
    await reload();
    setKeeping(false);
  };

  const pick = (videoId: number) => {
    setConfirmStop(false);
    setSelectedId(videoId);
  };

  const pasted = link.trim();
  const linkBusy = starting?.key === 'link' ? starting.mode : null;
  const watches = recordings.filter((r) => r.watch).length;

  return (
    <Box className="flex flex-col gap-4" data-testid="live-page">
      {/* Enter records, as it did before there was a Watch button */}
      <Box component="form" className="flex flex-wrap items-stretch gap-2" onSubmit={(e: React.FormEvent) => { e.preventDefault(); if (pasted && !starting) void start('link', 'record', { url: pasted }); }}>
        <Box className="min-w-[14rem] flex-1">
          <TextField
            fullWidth
            variant="outlined"
            placeholder="Paste a stream or channel link to watch or record it"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            inputProps={{ 'aria-label': 'Stream or channel link' }}
          />
        </Box>
        <Button type="button" variant="outlined" color="inherit" startIcon={<Eye size={16} />} disabled={!pasted || starting !== null} sx={{ whiteSpace: 'nowrap' }} onClick={() => void start('link', 'watch', { url: pasted })}>
          {linkBusy === 'watch' ? 'Starting...' : 'Watch'}
        </Button>
        <Button type="submit" variant="contained" color="primary" startIcon={<LiveIcon size={16} />} disabled={!pasted || starting !== null} sx={{ whiteSpace: 'nowrap' }}>
          {linkBusy === 'record' ? 'Starting...' : 'Record'}
        </Button>
      </Box>
      {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}
      {notice && <Alert severity="info" onClose={() => setNotice(null)}>{notice}</Alert>}

      {status && recordings.length === 0 && alsoLive.length === 0 && selectedId === null && (
        <Typography variant="body2" color="text.secondary" className="py-8 text-center">
          Nobody you follow is live right now. Paste a link above to watch or record any stream.
        </Typography>
      )}

      {selectedId !== null && (
        <Box className="min-w-0">
          <Box className="mb-2 flex flex-wrap items-center gap-2">
            <Typography variant="caption" color="text.secondary" className="flex-1">
              {selected
                ? [
                  stateLabel(selected, now),
                  selected.bytes > 0 ? formatBytes(selected.bytes) : '',
                  selected.watch ? 'not saved' : '',
                  FROM_START_CAPTION[selected.fromStart ?? ''] ?? '',
                ].filter(Boolean).join(' • ')
                : 'Saved'}
            </Typography>
            {selected?.watch && selected.state !== 'stopping' && (
              <Button size="small" variant="contained" color="primary" startIcon={<LiveIcon size={14} />} disabled={keeping} onClick={() => void keep(selected.videoId)}>
                {keeping ? 'Keeping...' : 'Keep'}
              </Button>
            )}
            {selected && (selected.state === 'recording' || (selected.watch && selected.state === 'ended')) && !confirmStop && (
              <Button size="small" variant="outlined" onClick={() => setConfirmStop(true)}>{selected.watch ? 'Stop watching' : 'Stop'}</Button>
            )}
            <Button size="small" variant="outlined" color="inherit" onClick={() => { setConfirmStop(false); setSelectedId(null); }}>Back to the wall</Button>
          </Box>
          {selected?.watch && selected.state === 'ended' && !confirmStop && (
            <Alert severity="info" className="mb-2">
              The stream ended. Keep what you watched as a recording, or it is removed once you leave this page.
            </Alert>
          )}
          {selected?.watch && selected.state === 'stopping' && (
            <Alert severity="info" className="mb-2">Finishing the clips you asked for. Nothing else is saved.</Alert>
          )}
          {selected && confirmStop && (selected.watch ? (
            <Alert
              severity="warning"
              className="mb-2"
              action={
                <Box className="flex gap-2">
                  <Button size="small" variant="contained" color="primary" onClick={() => setConfirmStop(false)}>Keep watching</Button>
                  <Button size="small" variant="outlined" color="warning" onClick={() => void stop(selected.videoId, true)}>Stop watching</Button>
                </Box>
              }
            >
              Stop watching this stream? Nothing is saved. Clips already being cut are finished; clips still in the list are lost.
            </Alert>
          ) : (
            <Alert
              severity="warning"
              className="mb-2"
              action={
                <Box className="flex gap-2">
                  <Button size="small" variant="contained" color="primary" onClick={() => setConfirmStop(false)}>Keep recording</Button>
                  <Button size="small" variant="outlined" color="warning" onClick={() => void stop(selected.videoId, false)}>Stop and save</Button>
                </Box>
              }
            >
              Stop recording this stream? What has been recorded is saved as the episode.
            </Alert>
          ))}
          {/* Keyed: each stream gets its own player, marks and clip queue */}
          <ClipEditor key={`${selectedId}:${resumes}`} token={token} videoId={selectedId} />
        </Box>
      )}

      {/* The stage already plays the picked one, so the wall shows the others */}
      {wall.length > 0 && (
        <>
          <Typography variant="subtitle2" color="text.secondary">
            {[
              recordings.length > watches ? `Recording now • ${recordings.length - watches}` : '',
              watches > 0 ? `Watching • ${watches}` : '',
            ].filter(Boolean).join(', ')}
          </Typography>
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
                busy={starting?.key === entry.channel.id ? starting.mode : null}
                disabled={starting !== null}
                onStart={(mode) => void start(entry.channel.id, mode, { channelId: entry.channel.id })}
              />
            ))}
          </Box>
        </>
      )}
    </Box>
  );
}
