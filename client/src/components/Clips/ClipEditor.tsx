// Tributary: the clip editor, at /clip/:videoId. Plays a stream while it records
// (its preview, through hls.js; Safari plays HLS itself),
// or a saved recording or download, with a timeline of all of it: scrub
// anywhere, mark an in and an out (I and O), and add the clip to a queue. Queued clips can be changed until
// the queue is cut, or each is cut as it is added. When a stream being watched is saved, the player moves
// to the saved file and keeps its place.
//
// Instant cuts (the default) start at the keyframe at or before the in
// point, so the in handle shows where the clip really starts. Exact cut
// re-encodes and starts on the frame marked.

import React, { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
  MenuItem,
  Select,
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
  previewAtQuality,
  streamUrl,
  type Clip,
  type ClipSource,
} from './clipsApi';
import ClipList from './ClipList';
import ScrubPreview, { type ScrubPreviewSource } from './ScrubPreview';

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

// A clip marked but not cut yet. The queue lives in this browser until it is cut.
interface QueuedClip {
  key: string;
  start: number;
  end: number;
  title: string;
  exact: boolean;
  error?: string;
}

const queueKey = (videoId: number) => `clipQueue:${videoId}`;
const CUT_AS_I_ADD_KEY = 'clipCutAsIAdd';
// The height a stream's preview plays at, picked in the player; none is the preview as recorded
const PREVIEW_QUALITY_KEY = 'clipPreviewQuality';
const readPreviewQuality = () => {
  const height = Number(localStorage.getItem(PREVIEW_QUALITY_KEY));
  return Number.isInteger(height) && height > 0 ? height : null;
};

const readQueue = (videoId: number): QueuedClip[] => {
  try {
    const saved = JSON.parse(localStorage.getItem(queueKey(videoId)) ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
};

type BlockState = 'queued' | 'making' | 'ready' | 'failed';

// A clip on the timeline: queued in this browser, or made (or being made) on the server
interface TimelineBlock {
  key: string;
  start: number;
  end: number;
  state: BlockState;
}

// Faint fill and a coloured top edge per state. Queued ones are dashed all round, since not cut yet;
// being made pulses. Some themes give these colours close hues, so the shape tells them apart too.
const BLOCK_STYLE: Record<BlockState, string> = {
  queued: 'bg-warning/10 border-2 border-dashed border-warning',
  making: 'bg-info/15 border-t-[3px] border-info animate-pulse',
  ready: 'bg-success/15 border-t-[3px] border-success',
  failed: 'bg-destructive/15 border-t-[3px] border-destructive',
};

const LEGEND: { label: string; swatch: string }[] = [
  { label: 'Selected', swatch: 'bg-primary' },
  { label: 'Queued', swatch: 'bg-warning/10 border border-dashed border-warning' },
  { label: 'Being made', swatch: 'bg-info' },
  { label: 'Done', swatch: 'bg-success' },
  { label: 'Failed', swatch: 'bg-destructive' },
];

interface TimelineProps {
  length: number;
  blocks: TimelineBlock[];
  current: number;
  inPoint: number | null;
  outPoint: number | null;
  // Where an instant cut really starts, when it differs from the in point
  cutStart: number | null;
  onSeek: (seconds: number) => void;
  onIn: (seconds: number) => void;
  onOut: (seconds: number) => void;
  // What the frame under the pointer is read from; null shows only its time
  preview: ScrubPreviewSource | null;
}

interface Hover {
  seconds: number;
  // From the bar's left edge, and the bar's width, in pixels
  x: number;
  width: number;
}

// The whole video so far, with every clip, the playhead and its time, and the in and out handles.
// Press anywhere to seek, or on a handle to drag it. Over the bar, and while dragging, the frame and time
// under the pointer show above it.
function Timeline({ length, blocks, current, inPoint, outPoint, cutStart, onSeek, onIn, onOut, preview }: TimelineProps) {
  const track = useRef<HTMLDivElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const dragging = useRef<'in' | 'out' | 'seek' | null>(null);
  const [hover, setHover] = useState<Hover | null>(null);
  const at = (seconds: number) => `${length > 0 ? clamp((seconds / length) * 100, 0, 100) : 0}%`;

  const timeFor = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || length <= 0) return 0;
    return clamp(((clientX - rect.left) / rect.width) * length, 0, length);
  };

  const pointAt = (clientX: number) => {
    const rect = track.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || length <= 0) return setHover(null);
    setHover({ seconds: timeFor(clientX), x: clamp(clientX - rect.left, 0, rect.width), width: rect.width });
  };

  const isOver = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = track.current?.getBoundingClientRect();
    return Boolean(rect) && event.clientX >= rect!.left && event.clientX <= rect!.right
      && event.clientY >= rect!.top && event.clientY <= rect!.bottom;
  };

  // A touch has no hover: its preview goes when the finger lifts
  const release = (event: React.PointerEvent<HTMLDivElement>) => {
    dragging.current = null;
    if (event.pointerType === 'mouse' && isOver(event)) setHover((previous) => previous && { ...previous });
    else setHover(null);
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
    pointAt(event.clientX);
  };

  // The time bubble follows the playhead but stays inside the bar at both ends
  useLayoutEffect(() => {
    const width = track.current?.clientWidth ?? 0;
    const tip = bubble.current;
    if (!tip || width === 0) return;
    const half = tip.offsetWidth / 2;
    const x = length > 0 ? (clamp(current, 0, length) / length) * width : 0;
    tip.style.left = `${clamp(x, half, Math.max(half, width - half))}px`;
  });

  const selection = inPoint !== null && outPoint !== null;
  // Dragging the playhead: the preview over it carries its time
  const scrubbing = hover !== null && dragging.current === 'seek';
  return (
    <Box className="select-none touch-none pt-9 pb-3">
      <div
        ref={track}
        role="slider"
        aria-label="Timeline"
        aria-valuemin={0}
        aria-valuemax={Math.round(length)}
        aria-valuenow={Math.round(current)}
        aria-valuetext={formatClipTime(current)}
        tabIndex={-1}
        className="relative h-11 rounded-md bg-muted cursor-pointer"
        onPointerDown={onPointerDown}
        onPointerMove={(event) => {
          if (dragging.current) move(event.clientX);
          if (dragging.current || event.pointerType === 'mouse') pointAt(event.clientX);
        }}
        onPointerUp={release}
        onPointerCancel={() => {
          dragging.current = null;
          setHover(null);
        }}
        onPointerLeave={() => !dragging.current && setHover(null)}
      >
        {blocks.map((block) => (
          <div
            key={block.key}
            data-testid={`timeline-block-${block.state}`}
            className={`absolute inset-y-0 pointer-events-none ${BLOCK_STYLE[block.state]}`}
            style={{ left: at(block.start), width: `max(2px, calc(${at(block.end)} - ${at(block.start)}))` }}
          />
        ))}
        {selection && (
          <div
            className="absolute inset-y-0 pointer-events-none bg-primary/30 border-y-2 border-primary"
            style={{ left: at(inPoint), width: `calc(${at(outPoint)} - ${at(inPoint)})` }}
          />
        )}
        {cutStart !== null && inPoint !== null && cutStart < inPoint && (
          // The extra an instant cut keeps before the in point
          <div
            className="absolute inset-y-0 pointer-events-none bg-primary/15"
            style={{ left: at(cutStart), width: `calc(${at(inPoint)} - ${at(cutStart)})` }}
          />
        )}
        {hover && !scrubbing && (
          <div
            data-testid="timeline-hover"
            className="absolute inset-y-0 w-px pointer-events-none bg-foreground/50"
            style={{ left: hover.x }}
          />
        )}
        <div className="absolute -top-1.5 bottom-0 w-0.5 -ml-px pointer-events-none bg-foreground" style={{ left: at(current) }} />
        <ScrubPreview source={preview} hover={hover} width={hover?.width ?? 0} />
        <div
          ref={bubble}
          data-testid="timeline-time"
          style={{ visibility: scrubbing ? 'hidden' : undefined }}
          className="absolute -top-8 -translate-x-1/2 pointer-events-none whitespace-nowrap rounded-md bg-foreground px-2 py-0.5 text-xs font-bold tabular-nums text-background"
        >
          {formatClipTime(current, true)}
          <span className="absolute left-1/2 top-full -ml-1 border-4 border-b-0 border-transparent border-t-foreground" />
        </div>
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
      {(blocks.length > 0 || selection) && (
        <Box className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
          {LEGEND.map(({ label, swatch }) => (
            <Typography key={label} variant="caption" color="text.secondary" className="flex items-center gap-1.5">
              <span className={`inline-block h-2.5 w-2.5 rounded-sm ${swatch}`} />
              {label}
            </Typography>
          ))}
        </Box>
      )}
    </Box>
  );
}

interface ClipEditorProps {
  token: string | null;
  /** The video to edit, where the editor sits inside another page (Live); its own page reads the route */
  videoId?: number;
}

export default function ClipEditor({ token, videoId: videoIdProp }: ClipEditorProps) {
  const { videoId: videoIdParam } = useParams<{ videoId: string }>();
  const videoId = videoIdProp ?? Number(videoIdParam);
  const ws = useContext(WebSocketContext);
  const subscribe = ws?.subscribe;
  const unsubscribe = ws?.unsubscribe;

  const videoRef = useRef<HTMLVideoElement>(null);
  const resumeAt = useRef<number | null>(null);
  // Whether the player was playing when its source changed under it (a new quality)
  const resumePlaying = useRef(false);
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
  const [queue, setQueue] = useState<QueuedClip[]>(() => readQueue(videoId));
  // The queued clip loaded back into in and out, while it is being changed
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [cutAsIAdd, setCutAsIAdd] = useState(() => localStorage.getItem(CUT_AS_I_ADD_KEY) === 'true');
  // Another video's editor reuses this component: switch to that video's queue before it is saved
  const [queueFor, setQueueFor] = useState(videoId);
  if (!Object.is(queueFor, videoId)) {
    setQueueFor(videoId);
    setQueue(readQueue(videoId));
    setEditingKey(null);
  }

  useEffect(() => {
    if (queue.length) localStorage.setItem(queueKey(videoId), JSON.stringify(queue));
    else localStorage.removeItem(queueKey(videoId));
  }, [queue, videoId]);
  useEffect(() => localStorage.setItem(CUT_AS_I_ADD_KEY, String(cutAsIAdd)), [cutAsIAdd]);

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
  // A watch is also asked about once its stream has ended: the asking is what keeps it from being thrown away
  const polling = recording || Boolean(source?.watching);
  useEffect(() => {
    if (!polling) return;
    const timer = setInterval(() => void loadSource(), SOURCE_POLL_MS);
    return () => clearInterval(timer);
  }, [polling, loadSource]);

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

  // A stream's preview can play lower than it records: each height is made on the server when it is first watched
  const [chosenHeight, setChosenHeight] = useState<number | null>(readPreviewQuality);
  // How tall the preview is as recorded, once the player has seen it
  const [sourceHeight, setSourceHeight] = useState<number | null>(null);
  const [heightFor, setHeightFor] = useState(videoId);
  if (!Object.is(heightFor, videoId)) {
    setHeightFor(videoId);
    setSourceHeight(null);
  }
  const qualities = useMemo(
    () => (mode === 'live' ? (source?.qualities ?? []).filter((height) => !sourceHeight || height < sourceHeight) : []),
    [mode, source?.qualities, sourceHeight]
  );
  const playingHeight = chosenHeight !== null && qualities.includes(chosenHeight) ? chosenHeight : null;
  const playerSrc = src && mode === 'live' ? previewAtQuality(src, playingHeight) : src;
  const pickQuality = (height: number | null) => {
    const video = videoRef.current;
    if (video && height !== playingHeight) {
      // The new quality takes over where this one was
      resumeAt.current = video.currentTime;
      resumePlaying.current = !video.paused;
    }
    setChosenHeight(height);
    if (height) localStorage.setItem(PREVIEW_QUALITY_KEY, String(height));
    else localStorage.removeItem(PREVIEW_QUALITY_KEY);
  };
  // The preview as recorded tells its height; a lower one that comes out no smaller means the source is that small
  const onResize = () => {
    const height = videoRef.current?.videoHeight ?? 0;
    if (mode !== 'live' || height <= 0) return;
    if (playingHeight === null || height < playingHeight) setSourceHeight(height);
  };
  // Read when the player starts; keeping a watch must not start the player again
  const watchingRef = useRef(false);
  watchingRef.current = Boolean(source?.watching);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playerSrc || !mode) return;
    let cancelled = false;
    let hls: HlsType | null = null;
    const startAt = resumeAt.current;
    resumeAt.current = null;
    const startPlaying = resumePlaying.current;
    resumePlaying.current = false;
    setPlayerError(null);
    const seekToStart = () => {
      if (startAt !== null) video.currentTime = startAt;
    };
    // A new quality picked while it played goes on playing
    const playIfWasPlaying = () => {
      if (startPlaying) video.play().catch(() => {});
    };
    // A watch was opened to look at the stream: it plays by itself, muted where the browser only allows that
    const playIfWatching = () => {
      if (!watchingRef.current || startAt !== null) return;
      video.play().catch(() => {
        video.muted = true;
        video.play().catch(() => {});
      });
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
          hls.on(Hls.Events.MANIFEST_PARSED, playIfWatching);
          hls.on(Hls.Events.MANIFEST_PARSED, playIfWasPlaying);
          hls.loadSource(playerSrc);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = streamUrl(playerSrc, token);
          video.addEventListener('loadedmetadata', seekToStart, { once: true });
          video.addEventListener('loadedmetadata', playIfWatching, { once: true });
          video.addEventListener('loadedmetadata', playIfWasPlaying, { once: true });
        } else {
          setPlayerError('This browser cannot play the preview of a stream that is recording.');
        }
      });
    } else {
      setSegmentStarts([]);
      video.src = streamUrl(playerSrc, token);
      video.addEventListener('loadedmetadata', seekToStart, { once: true });
    }

    return () => {
      cancelled = true;
      hls?.destroy();
      video.removeEventListener('loadedmetadata', seekToStart);
      video.removeEventListener('loadedmetadata', playIfWatching);
      video.removeEventListener('loadedmetadata', playIfWasPlaying);
      video.removeAttribute('src');
      video.load();
    };
  }, [mode, playerSrc, token]);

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

  // The timeline's preview reads the same source as the player
  const audioOnly = Boolean(source?.audioOnly);
  const scrubSource = useMemo<ScrubPreviewSource | null>(
    () => (mode && src ? { mode, src, token, audioOnly } : null),
    [mode, src, token, audioOnly]
  );

  const blocks = useMemo<TimelineBlock[]>(
    () => [
      ...clips
        .filter((clip) => clip.status !== 'missing')
        .map((clip) => ({
          key: `clip-${clip.id}`,
          start: clip.startSeconds,
          end: clip.endSeconds,
          state: clip.status as BlockState,
        })),
      // The one being changed shows as the selection instead
      ...queue
        .filter((item) => item.key !== editingKey)
        .map((item) => ({ key: item.key, start: item.start, end: item.end, state: 'queued' as const })),
    ],
    [clips, queue, editingKey]
  );

  // Cuts one clip; gives back the error, or null once the server has it
  const cut = async (item: QueuedClip): Promise<string | null> => {
    try {
      const clip = await makeClip(token, videoId, {
        start: item.start,
        end: item.end,
        title: item.title.trim() || undefined,
        exact: item.exact,
      });
      setClips((previous) => [clip, ...previous.filter((c) => c.id !== clip.id)]);
      return null;
    } catch (err) {
      return errorText(err, 'Could not make the clip');
    }
  };

  const clearMarks = () => {
    setInPoint(null);
    setOutPoint(null);
    setTitle('');
    setEditingKey(null);
  };

  // Puts an item in the queue, in place of the one being changed if there is one
  const putInQueue = (item: QueuedClip) =>
    setQueue((previous) =>
      previous.some((q) => q.key === item.key) ? previous.map((q) => (q.key === item.key ? item : q)) : [...previous, item]
    );

  const addToQueue = async () => {
    if (inPoint === null || outPoint === null) return;
    const item: QueuedClip = {
      key: editingKey ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      start: inPoint,
      end: outPoint,
      title,
      exact,
    };
    // A queued clip being changed goes back in the queue, whatever the switch says
    const editing = editingKey !== null;
    setNotice(null);
    clearMarks();
    if (!cutAsIAdd || editing) {
      putInQueue(item);
      return;
    }
    setSubmitting(true);
    const error = await cut(item);
    setSubmitting(false);
    if (error) {
      putInQueue({ ...item, error });
      setNotice({ severity: 'error', text: `${error}. It is kept in the queue.` });
    } else {
      setQueue((previous) => previous.filter((q) => q.key !== item.key));
      setNotice({
        severity: 'success',
        text: item.exact
          ? 'Making the clip. An exact cut is encoded, so it takes a little while.'
          : 'Making the clip. It is ready in a few seconds.',
      });
    }
  };

  // One at a time, in order; the server cuts a few at once and holds the rest
  const cutQueue = async () => {
    const items = queue.filter((q) => q.key !== editingKey);
    if (!items.length) return;
    setSubmitting(true);
    setNotice(null);
    let made = 0;
    for (const item of items) {
      const error = await cut(item);
      if (error) putInQueue({ ...item, error });
      else {
        made += 1;
        setQueue((previous) => previous.filter((q) => q.key !== item.key));
      }
    }
    setSubmitting(false);
    const failed = items.length - made;
    setNotice(
      failed
        ? { severity: 'error', text: `${made} of ${items.length} clips sent. ${failed} could not be made and ${failed === 1 ? 'is' : 'are'} still in the queue.` }
        : { severity: 'success', text: `Making ${made} clip${made === 1 ? '' : 's'}. ${made === 1 ? 'It shows' : 'They show'} below when ready.` }
    );
  };

  const editQueued = (item: QueuedClip) => {
    setEditingKey(item.key);
    setInPoint(item.start);
    setOutPoint(item.end);
    setTitle(item.title);
    setExact(item.exact);
    seek(item.start);
  };

  const removeQueued = (key: string) => {
    setQueue((previous) => previous.filter((q) => q.key !== key));
    if (editingKey === key) clearMarks();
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
            <Chip size="small" color="error" variant={source?.watching ? 'outlined' : 'filled'} icon={<LiveIcon size={14} />} label={source?.watching ? 'Watching' : 'Recording'} />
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
              ? source.watching
                ? 'Getting the stream. It plays here once its first seconds are ready.'
                : source.livePreview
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
                onResize={onResize}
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
              <Box className="flex-1" />
              {qualities.length > 0 && (
                <Tooltip title="Lower qualities are made on the server as they play">
                  <Select
                    size="small"
                    value={playingHeight ?? 'source'}
                    onChange={(e) => pickQuality(e.target.value === 'source' ? null : Number(e.target.value))}
                    inputProps={{ 'aria-label': 'Preview quality' }}
                    className="min-w-[110px]"
                  >
                    <MenuItem value="source">{sourceHeight ? `Source (${sourceHeight}p)` : 'Source'}</MenuItem>
                    {qualities.map((height) => (
                      <MenuItem key={height} value={height}>{`${height}p`}</MenuItem>
                    ))}
                  </Select>
                </Tooltip>
              )}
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
              blocks={blocks}
              current={current}
              inPoint={inPoint}
              outPoint={outPoint}
              cutStart={cutStart}
              onSeek={seek}
              onIn={markIn}
              onOut={markOut}
              preview={scrubSource}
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
              <Box className="flex items-center gap-1">
                {editingKey && (
                  <Button variant="text" color="inherit" onClick={clearMarks}>
                    Cancel
                  </Button>
                )}
                <Button
                  variant="contained"
                  color="primary"
                  startIcon={<ClipIcon size={16} />}
                  onClick={() => void addToQueue()}
                  disabled={!selection || submitting}
                >
                  {editingKey ? 'Update' : cutAsIAdd ? 'Cut clip' : 'Add to queue'}
                </Button>
              </Box>
            </Box>
            <FormControlLabel
              className="mt-1"
              control={
                <Switch
                  checked={cutAsIAdd}
                  onChange={(event: React.ChangeEvent<HTMLInputElement>) => setCutAsIAdd(event.target.checked)}
                />
              }
              label="Cut as I add"
            />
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

        {queue.length > 0 && (
          <Box className="mt-6" data-testid="clip-queue">
            <Box className="flex items-center gap-2 mb-1">
              <Typography variant="subtitle2" className="flex-1">
                Queue ({queue.length})
              </Typography>
              <Button
                size="small"
                variant="contained"
                startIcon={<ClipIcon size={14} />}
                onClick={() => void cutQueue()}
                disabled={submitting || queue.every((q) => q.key === editingKey)}
              >
                Cut queue
              </Button>
            </Box>
            <Box className="flex flex-col gap-1">
              {queue.map((item) => (
                <Box
                  key={item.key}
                  className={`flex items-center gap-2 flex-wrap rounded-md border px-2 py-1 ${
                    item.key === editingKey ? 'border-primary' : 'border-border'
                  }`}
                >
                  <Button
                    size="small"
                    variant="text"
                    color="inherit"
                    className="tabular-nums"
                    onClick={() => seek(item.start)}
                    aria-label={`Go to ${formatClipTime(item.start)}`}
                  >
                    {formatClipTime(item.start, true)} – {formatClipTime(item.end, true)}
                  </Button>
                  <Typography variant="body2" className="flex-1 min-w-0 truncate">
                    {item.title.trim() || `${video?.title ?? 'Clip'} at ${formatClipTime(item.start)}`}
                    {item.exact && (
                      <Typography component="span" variant="caption" color="text.secondary">
                        {' '}
                        · exact
                      </Typography>
                    )}
                  </Typography>
                  {item.error && (
                    <Typography variant="caption" color="error" className="w-full order-last">
                      {item.error}
                    </Typography>
                  )}
                  {item.key === editingKey ? (
                    <Typography variant="caption" color="text.secondary">
                      Changing above
                    </Typography>
                  ) : (
                    <Button size="small" variant="text" onClick={() => editQueued(item)} disabled={submitting}>
                      Edit
                    </Button>
                  )}
                  <Button size="small" variant="text" color="error" onClick={() => removeQueued(item.key)} disabled={submitting}>
                    Remove
                  </Button>
                </Box>
              ))}
            </Box>
          </Box>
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
