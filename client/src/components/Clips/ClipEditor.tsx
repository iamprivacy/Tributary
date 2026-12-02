// Tributary: the clip editor, at /clip/:videoId. Plays a stream while it records
// (its preview, through hls.js; Safari plays HLS itself),
// or a saved recording or download, with a timeline of all of it: scrub
// anywhere, mark an in and an out (I and O), and cut a clip. When a stream being watched is saved, the player moves
// to the saved file and keeps its place.
//
// Instant cuts (the default) start at the keyframe at or before the in
// point, so the in handle shows where the clip really starts. Exact cut
// re-encodes and starts on the frame marked.

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useParams } from 'react-router-dom';
import type HlsType from 'hls.js';
import {
  ChevronLeft,
  ChevronRight,
  Pause as PauseIcon,
  Play as PlayIcon,
  Radio as LiveIcon,
  Scissors as ClipIcon,
  SkipBack,
  SkipForward,
} from '../../lib/icons';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  FormControlLabel,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '../ui';
import WebSocketContext, { CONNECTION_RESTORED } from '../../contexts/WebSocketContext';
import {
  errorText,
  formatClipTime,
  getClipSource,
  listClips,
  makeClip,
  streamUrl,
  type Clip,
  type ClipSource,
} from './clipsApi';
import ClipList from './ClipList';

// The editor reloads the source this often while a stream records, in
// case the event that it was saved is missed
const SOURCE_POLL_MS = 15000;
// And its clips while one is being made
const CLIPS_POLL_MS = 4000;
const QUICK_RANGES = [30, 60, 120];
const SEEK_STEP = 5;
const NUDGE_STEP = 1;
// How close to the end of a recording counts as watching it live
const LIVE_EDGE_SECONDS = 8;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

type Notice = { severity: 'success' | 'error' | 'info'; text: string };

interface TimelineProps {
  length: number;
  current: number;
  inPoint: number | null;
  outPoint: number | null;
  // Where an instant cut really starts, when it differs from the in point
  cutStart: number | null;
  onSeek: (seconds: number) => void;
  onIn: (seconds: number) => void;
  onOut: (seconds: number) => void;
}

// The whole video so far, with the playhead and the in and out handles.
// Press anywhere to seek, or on a handle to drag it.
function Timeline({ length, current, inPoint, outPoint, cutStart, onSeek, onIn, onOut }: TimelineProps) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef<'in' | 'out' | 'seek' | null>(null);
  const at = (seconds: number) => `${length > 0 ? clamp((seconds / length) * 100, 0, 100) : 0}%`;

  const timeFor = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || length <= 0) return 0;
    return clamp(((clientX - rect.left) / rect.width) * length, 0, length);
  };

  const move = (clientX: number) => {
    const seconds = timeFor(clientX);
    if (dragging.current === 'in') onIn(seconds);
    else if (dragging.current === 'out') onOut(seconds);
    else if (dragging.current === 'seek') onSeek(seconds);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || length <= 0) return;
    const near = (seconds: number | null) =>
      seconds !== null && Math.abs(((seconds / length) * rect.width + rect.left) - event.clientX) <= 12;
    dragging.current = near(outPoint) ? 'out' : near(inPoint) ? 'in' : 'seek';
    event.currentTarget.setPointerCapture(event.pointerId);
    move(event.clientX);
  };

  const selection = inPoint !== null && outPoint !== null;
  return (
    <Box className="select-none touch-none py-3">
      <div
        ref={track}
        role="slider"
        aria-label="Timeline"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(current)}
        aria-valuetext={formatClipTime(current)}
        tabIndex={-1}
        className="relative h-10 rounded-md bg-muted cursor-pointer"
        onPointerDown={onPointerDown}
        onPointerMove={(event) => dragging.current && move(event.clientX)}
        onPointerUp={() => (dragging.current = null)}
        onPointerCancel={() => (dragging.current = null)}
      >
        {selection && (
          <div
            className="absolute inset-y-0 bg-primary/30 border-y-2 border-primary"
            style={{ left: at(inPoint), width: `calc(${at(outPoint)} - ${at(inPoint)})` }}
          />
        )}
        {cutStart !== null && inPoint !== null && cutStart < inPoint && (
          // The extra an instant cut keeps before the in point
          <div
            className="absolute inset-y-0 bg-primary/15"
            style={{ left: at(cutStart), width: `calc(${at(inPoint)} - ${at(cutStart)})` }}
          />
        )}
        <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: at(current) }} />
        {inPoint !== null && (
          <div
            className="absolute -inset-y-1 w-1.5 -ml-[3px] rounded-sm bg-primary"
            style={{ left: at(inPoint) }}
            title={`In ${formatClipTime(inPoint, true)}`}
          />
        )}
        {outPoint !== null && (
          <div
            className="absolute -inset-y-1 w-1.5 -ml-[3px] rounded-sm bg-primary"
            style={{ left: at(outPoint) }}
            title={`Out ${formatClipTime(outPoint, true)}`}
          />
        )}
      </div>
      <Box className="flex justify-between mt-1">
        <Typography variant="caption" color="text.secondary">
          0:00
        </Typography>
        <Typography variant="caption" color="text.secondary">
          {formatClipTime(length)}
        </Typography>
      </Box>
    </Box>
  );
}

interface ClipEditorProps {
  token: string | null;
}

export default function ClipEditor({ token }: ClipEditorProps) {
  const { videoId: videoIdParam } = useParams<{ videoId: string }>();
  const videoId = Number(videoIdParam);
  const ws = useContext(WebSocketContext);
  const subscribe = ws?.subscribe;
  const unsubscribe = ws?.unsubscribe;

  const videoRef = useRef<HTMLVideoElement>(null);
  const resumeAt = useRef<number | null>(null);
  const [source, setSource] = useState<ClipSource | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [length, setLength] = useState(0);
  const [current, setCurrent] = useState(0);
  const [paused, setPaused] = useState(true);
  // Where each preview segment starts: an instant cut starts at one
  const [segmentStarts, setSegmentStarts] = useState<number[]>([]);
  const [inPoint, setInPoint] = useState<number | null>(null);
  const [outPoint, setOutPoint] = useState<number | null>(null);
  const [title, setTitle] = useState('');
  const [exact, setExact] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [clips, setClips] = useState<Clip[]>([]);

  const loadSource = useCallback(async () => {
    if (!token || !Number.isFinite(videoId)) return;
    try {
      const next = await getClipSource(token, videoId);
      setLoadError(null);
      setSource((previous) => {
        if (previous && previous.src !== next.src && videoRef.current) {
          // Saved while being watched: the saved file takes over where the preview was
          resumeAt.current = videoRef.current.currentTime;
        }
        return next;
      });
      if (next.seconds) setLength((previous) => Math.max(previous, next.seconds ?? 0));
    } catch (err) {
      setLoadError(errorText(err, 'Could not load this video'));
    }
  }, [token, videoId]);

  const loadClips = useCallback(async () => {
    if (!token || !Number.isFinite(videoId)) return;
    try {
      setClips((await listClips(token, { video_id: videoId, limit: 100 })).clips);
    } catch {
      // The list stays as it was; the next event or poll tries again
    }
  }, [token, videoId]);

  useEffect(() => {
    void loadSource();
    void loadClips();
  }, [loadSource, loadClips]);

  const recording = Boolean(source?.recording);
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => void loadSource(), SOURCE_POLL_MS);
    return () => clearInterval(timer);
  }, [recording, loadSource]);

  const making = clips.some((clip) => clip.status === 'making');
  useEffect(() => {
    if (!making) return;
    const timer = setInterval(() => void loadClips(), CLIPS_POLL_MS);
    return () => clearInterval(timer);
  }, [making, loadClips]);

  useEffect(() => {
    if (!subscribe || !unsubscribe) return;
    const clipsFilter = (message: { destination?: string; source?: string; type?: string }) =>
      message.destination === 'broadcast' && message.source === 'clips' && message.type === 'clipsUpdated';
    const liveFilter = (message: { source?: string; type?: string }) =>
      (message.source === 'live' && message.type === 'recordingsUpdated') || message.type === CONNECTION_RESTORED;
    const onClips = () => void loadClips();
    const onLive = () => void loadSource();
    subscribe(clipsFilter, onClips);
    subscribe(liveFilter, onLive);
    return () => {
      unsubscribe(onClips);
      unsubscribe(onLive);
    };
  }, [subscribe, unsubscribe, loadClips, loadSource]);

  // The player: hls.js for the preview (loaded only here), the file itself once saved
  const mode = source?.mode ?? null;
  const src = source?.src ?? null;
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src || !mode) return;
    let cancelled = false;
    let hls: HlsType | null = null;
    const startAt = resumeAt.current;
    resumeAt.current = null;
    setPlayerError(null);
    const seekToStart = () => {
      if (startAt !== null) video.currentTime = startAt;
    };

    if (mode === 'live') {
      void import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return;
        if (Hls.isSupported()) {
          // An EVENT playlist: it grows, and all of it stays seekable
          hls = new Hls({
            startPosition: startAt ?? -1,
            lowLatencyMode: false,
            // The playlist and segment requests carry the token in the header
            xhrSetup: (xhr: XMLHttpRequest) => {
              if (token) xhr.setRequestHeader('x-access-token', token);
            },
          });
          hls.on(Hls.Events.LEVEL_UPDATED, (_event, data) => {
            const fragments = data.details.fragments;
            setSegmentStarts(fragments.map((fragment) => fragment.start));
            const last = fragments[fragments.length - 1];
            if (last) setLength((previous) => Math.max(previous, last.start + last.duration));
          });
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) setPlayerError(`The preview could not be played (${data.details}).`);
          });
          hls.loadSource(src);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = streamUrl(src, token);
          video.addEventListener('loadedmetadata', seekToStart, { once: true });
        } else {
          setPlayerError('This browser cannot play the preview of a stream that is recording.');
        }
      });
    } else {
      setSegmentStarts([]);
      video.src = streamUrl(src, token);
      video.addEventListener('loadedmetadata', seekToStart, { once: true });
    }

    return () => {
      cancelled = true;
      hls?.destroy();
      video.removeEventListener('loadedmetadata', seekToStart);
      video.removeAttribute('src');
      video.load();
    };
  }, [mode, src, token]);

  // The file's own length once saved; the preview's grows with its playlist
  useEffect(() => {
    if (mode === 'file') setLength(source?.seconds ?? 0);
  }, [mode, source?.seconds]);

  const onTimeUpdate = () => setCurrent(videoRef.current?.currentTime ?? 0);
  const onDurationChange = () => {
    const duration = videoRef.current?.duration ?? NaN;
    if (Number.isFinite(duration) && duration > 0) {
      setLength((previous) => (mode === 'file' ? duration : Math.max(previous, duration)));
    }
  };

  const seek = useCallback(
    (seconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      const target = clamp(seconds, 0, length || seconds);
      video.currentTime = target;
      setCurrent(target);
    },
    [length]
  );

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }, []);

  const markIn = useCallback(
    (seconds: number) => {
      const value = clamp(seconds, 0, length);
      setInPoint(value);
      setOutPoint((out) => (out !== null && out <= value ? null : out));
    },
    [length]
  );

  const markOut = useCallback(
    (seconds: number) => {
      const value = clamp(seconds, 0, length);
      setOutPoint(value);
      setInPoint((start) => (start !== null && start >= value ? null : start));
    },
    [length]
  );

  const goLive = () => {
    seek(Math.max(0, length - 3));
    void videoRef.current?.play().catch(() => undefined);
  };

  // The last so many seconds up to the playhead, as Twitch clips them
  const lastSeconds = (seconds: number) => {
    const end = videoRef.current?.currentTime ?? current;
    setInPoint(Math.max(0, end - seconds));
    setOutPoint(end);
  };

  // I and O mark at the playhead; space plays; the arrows step
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const now = videoRef.current?.currentTime ?? 0;
      switch (event.key) {
        case 'i':
        case 'I':
          markIn(now);
          break;
        case 'o':
        case 'O':
          markOut(now);
          break;
        case ' ':
          if (target && target.tagName === 'BUTTON') return;
          togglePlay();
          break;
        case 'ArrowLeft':
          seek(now - (event.shiftKey ? NUDGE_STEP : SEEK_STEP));
          break;
        case 'ArrowRight':
          seek(now + (event.shiftKey ? NUDGE_STEP : SEEK_STEP));
          break;
        default:
          return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [markIn, markOut, seek, togglePlay]);

  // Where an instant cut of the preview really starts: the segment the in point falls in
  const cutStart = useMemo(() => {
    if (exact || inPoint === null || segmentStarts.length === 0) return null;
    let start = 0;
    for (const segmentStart of segmentStarts) {
      if (segmentStart > inPoint + 0.001) break;
      start = segmentStart;
    }
    return start;
  }, [exact, inPoint, segmentStarts]);

  const selection = inPoint !== null && outPoint !== null && outPoint - inPoint >= 0.5;

  const create = async () => {
    if (inPoint === null || outPoint === null) return;
    setSubmitting(true);
    setNotice(null);
    try {
      const clip = await makeClip(token, videoId, { start: inPoint, end: outPoint, title: title.trim() || undefined, exact });
      setClips((previous) => [clip, ...previous.filter((c) => c.id !== clip.id)]);
      setTitle('');
      setNotice({
        severity: 'success',
        text: exact
          ? 'Making the clip. An exact cut is encoded, so it takes a little while.'
          : 'Making the clip. It is ready in a few seconds.',
      });
    } catch (err) {
      setNotice({ severity: 'error', text: errorText(err, 'Could not make the clip') });
    } finally {
      setSubmitting(false);
    }
  };

  if (!Number.isFinite(videoId)) {
    return <Alert severity="error">No such video.</Alert>;
  }

  const video = source?.video;
  const atLiveEdge = recording && length - current <= LIVE_EDGE_SECONDS;
  return (
    <Card elevation={8} style={{ marginBottom: 16 }}>
      <CardContent>
        <Box className="flex items-start gap-2 mb-3 min-w-0">
          <ClipIcon size={22} className="mt-1 shrink-0 text-primary" />
          <Box className="min-w-0 flex-1">
            <Typography variant="h6" component="h2" className="break-words">
              {video?.title ?? 'Clip editor'}
            </Typography>
            {video?.channelName && (
              <Typography variant="body2" color="text.secondary">
                <RouterLink to={`/channel/${video.channelId}`} className="text-primary hover:underline">
                  {video.channelName}
                </RouterLink>
                {' • '}
                <RouterLink to="/clips" className="text-primary hover:underline">
                  All clips
                </RouterLink>
              </Typography>
            )}
          </Box>
          {recording && (
            <Chip size="small" color="error" variant="filled" icon={<LiveIcon size={14} />} label="Recording" />
          )}
        </Box>

        {loadError && <Alert severity="error">{loadError}</Alert>}
        {!source && !loadError && (
          <Box className="flex justify-center py-10">
            <CircularProgress />
          </Box>
        )}
        {source && !source.mode && (
          <Alert severity="info">
            {source.recording
              ? source.livePreview
                ? 'This stream has only just started recording. It can be clipped once its first seconds are ready.'
                : 'Watching and clipping streams while they record is turned off in Settings > Core. This stream can be clipped once it is saved.'
              : 'This video has no file to clip. Download it first.'}
          </Alert>
        )}

        {source?.mode && (
          <>
            <Box className="relative rounded-md overflow-hidden bg-black">
              <video
                ref={videoRef}
                data-testid="clip-video"
                controls
                playsInline
                className="w-full block"
                style={{ maxHeight: '60vh' }}
                onTimeUpdate={onTimeUpdate}
                onDurationChange={onDurationChange}
                onPlay={() => setPaused(false)}
                onPause={() => setPaused(true)}
              />
            </Box>
            {playerError && (
              <Alert severity="error" className="mt-2">
                {playerError}
              </Alert>
            )}

            <Box className="flex items-center gap-1 flex-wrap mt-3">
              <Tooltip title={paused ? 'Play (space)' : 'Pause (space)'}>
                <Button size="small" variant="outlined" color="inherit" onClick={togglePlay} aria-label={paused ? 'Play' : 'Pause'}>
                  {paused ? <PlayIcon size={16} /> : <PauseIcon size={16} />}
                </Button>
              </Tooltip>
              <Tooltip title={`Back ${SEEK_STEP} s (left arrow)`}>
                <Button size="small" variant="outlined" color="inherit" onClick={() => seek(current - SEEK_STEP)} aria-label={`Back ${SEEK_STEP} seconds`}>
                  <SkipBack size={16} />
                </Button>
              </Tooltip>
              <Tooltip title={`Forward ${SEEK_STEP} s (right arrow)`}>
                <Button size="small" variant="outlined" color="inherit" onClick={() => seek(current + SEEK_STEP)} aria-label={`Forward ${SEEK_STEP} seconds`}>
                  <SkipForward size={16} />
                </Button>
              </Tooltip>
              <Typography variant="body2" className="tabular-nums px-2">
                {formatClipTime(current, true)} / {formatClipTime(length)}
              </Typography>
              <Box className="flex-1" />
              {recording && (
                <Button
                  size="small"
                  variant={atLiveEdge ? 'contained' : 'outlined'}
                  color="error"
                  startIcon={<LiveIcon size={14} />}
                  onClick={goLive}
                >
                  {atLiveEdge ? 'Live' : 'Go live'}
                </Button>
              )}
            </Box>

            <Timeline
              length={length}
              current={current}
              inPoint={inPoint}
              outPoint={outPoint}
              cutStart={cutStart}
              onSeek={seek}
              onIn={markIn}
              onOut={markOut}
            />

            <Box className="flex items-center gap-2 flex-wrap">
              <Tooltip title="Mark the clip's start at the playhead (I)">
                <Button size="small" variant="outlined" onClick={() => markIn(current)}>
                  Set in
                </Button>
              </Tooltip>
              <Tooltip title="Mark the clip's end at the playhead (O)">
                <Button size="small" variant="outlined" onClick={() => markOut(current)}>
                  Set out
                </Button>
              </Tooltip>
              <Typography variant="caption" color="text.secondary">
                Quick:
              </Typography>
              {QUICK_RANGES.map((seconds) => (
                <Tooltip key={seconds} title={`The ${seconds < 60 ? `${seconds} seconds` : `${seconds / 60} minute${seconds > 60 ? 's' : ''}`} up to the playhead`}>
                  <Button size="small" variant="text" onClick={() => lastSeconds(seconds)}>
                    Last {seconds < 60 ? `${seconds} s` : `${seconds / 60} min`}
                  </Button>
                </Tooltip>
              ))}
            </Box>

            <Box className="grid gap-2 sm:grid-cols-2 mt-3">
              {(['in', 'out'] as const).map((which) => {
                const value = which === 'in' ? inPoint : outPoint;
                const set = which === 'in' ? markIn : markOut;
                return (
                  <Box key={which} className="flex items-center gap-1 rounded-md border border-border px-2 py-1">
                    <Typography variant="body2" className="w-8">
                      {which === 'in' ? 'In' : 'Out'}
                    </Typography>
                    <Button
                      size="small"
                      variant="text"
                      color="inherit"
                      disabled={value === null}
                      onClick={() => value !== null && seek(value)}
                      className="tabular-nums flex-1 justify-start"
                      aria-label={`Go to the ${which} point`}
                    >
                      {value === null ? 'not set' : formatClipTime(value, true)}
                    </Button>
                    <Tooltip title={`${which === 'in' ? 'In' : 'Out'} ${NUDGE_STEP} s earlier`}>
                      <span>
                        <Button size="small" variant="text" color="inherit" disabled={value === null} onClick={() => value !== null && set(value - NUDGE_STEP)} aria-label={`${which} point earlier`}>
                          <ChevronLeft size={16} />
                        </Button>
                      </span>
                    </Tooltip>
                    <Tooltip title={`${which === 'in' ? 'In' : 'Out'} ${NUDGE_STEP} s later`}>
                      <span>
                        <Button size="small" variant="text" color="inherit" disabled={value === null} onClick={() => value !== null && set(value + NUDGE_STEP)} aria-label={`${which} point later`}>
                          <ChevronRight size={16} />
                        </Button>
                      </span>
                    </Tooltip>
                  </Box>
                );
              })}
            </Box>

            <Typography variant="caption" color="text.secondary" component="p" className="mt-2">
              {selection
                ? `${formatClipTime(outPoint - inPoint, true)} marked. ` +
                  (exact || source.audioOnly
                    ? 'The clip starts and ends on the frames marked.'
                    : cutStart !== null && cutStart < inPoint - 0.05
                      ? `An instant cut starts at the keyframe at ${formatClipTime(cutStart, true)}, ${(inPoint - cutStart).toFixed(1)} s before the in point, so nothing marked is left out.`
                      : 'An instant cut starts at the keyframe at or just before the in point, so nothing marked is left out.')
                : 'Mark an in and an out with the buttons, the I and O keys, or by dragging on the timeline.'}
            </Typography>

            <Box className="flex items-end gap-3 flex-wrap mt-3">
              <Box className="flex-1 min-w-[14rem]">
                <TextField
                  label="Clip title"
                  fullWidth
                  size="small"
                  value={title}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder={inPoint !== null ? `${video?.title ?? 'Clip'} at ${formatClipTime(inPoint)}` : undefined}
                  inputProps={{ maxLength: 200 }}
                />
              </Box>
              {!source.audioOnly && (
                <Box className="flex items-center">
                  <FormControlLabel
                    control={<Switch checked={exact} onChange={(event: React.ChangeEvent<HTMLInputElement>) => setExact(event.target.checked)} />}
                    label="Exact cut"
                  />
                </Box>
              )}
              <Button
                variant="contained"
                color="primary"
                startIcon={<ClipIcon size={16} />}
                onClick={() => void create()}
                disabled={!selection || submitting}
              >
                Create clip
              </Button>
            </Box>
            {!source.audioOnly && (
              <Typography variant="caption" color="text.secondary" component="p" className="mt-1">
                Exact cut re-encodes the clip so it starts on the exact frame, which takes longer. Without it, the clip
                is copied as it is and may start up to a couple of seconds early.
              </Typography>
            )}
            {notice && (
              <Alert severity={notice.severity} className="mt-3" onClose={() => setNotice(null)}>
                {notice.text}
              </Alert>
            )}
          </>
        )}

        <Box className="mt-6">
          <Typography variant="subtitle2" className="mb-1">
            Clips of this video
          </Typography>
          <ClipList
            token={token}
            clips={clips}
            onDeleted={(id) => setClips((previous) => previous.filter((clip) => clip.id !== id))}
            emptyText="None yet."
          />
        </Box>
      </CardContent>
    </Card>
  );
}
