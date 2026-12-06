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
  VolumeX,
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
  getSoundLevels,
  listClips,
  makeClip,
  codecName,
  previewAtQuality,
  previewPlayable,
  streamUrl,
  type Clip,
  type ClipSource,
  type SoundLevels,
} from './clipsApi';
import ClipList from './ClipList';
import type { ScrubPreviewSource } from './ScrubPreview';
import TapeTimeline, { type BlockState, type TimelineBlock } from './TapeTimeline';

// The editor reloads the source this often while a stream records, in
// case the event that it was saved is missed
const SOURCE_POLL_MS = 15000;
// A stream starts with its sound on at this volume
const START_VOLUME = 0.5;
// The sound levels while the server reads them, and while a stream records
const SOUND_MAKING_MS = 3000;
const SOUND_RECORDING_MS = 10000;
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
  // A source this browser cannot decode (HEVC, AV1 or VP9 on some browsers) plays at a quality made on the
  // server instead: found from the codecs the server names, or from the player failing on them
  const [codecRefused, setCodecRefused] = useState(false);
  const [refusedFor, setRefusedFor] = useState(videoId);
  if (!Object.is(refusedFor, videoId)) {
    setRefusedFor(videoId);
    setCodecRefused(false);
  }
  const sourcePlayable = mode !== 'live' || (!codecRefused && previewPlayable(source?.previewCodecs));
  const qualities = useMemo(() => {
    if (mode !== 'live') return [];
    const heights = source?.qualities ?? [];
    // An unplayable source offers its own height too, made on the server like the lower ones
    return heights.filter((height) => !sourceHeight || (sourcePlayable ? height < sourceHeight : height <= sourceHeight));
  }, [mode, source?.qualities, sourceHeight, sourcePlayable]);
  const fallbackHeight = sourcePlayable ? null : (qualities[0] ?? null);
  const playingHeight = chosenHeight !== null && qualities.includes(chosenHeight) ? chosenHeight : fallbackHeight;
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
  // Whether the stream's start volume was set, and whether the browser made it start muted
  const volumeSet = useRef(false);
  const [mutedByBrowser, setMutedByBrowser] = useState(false);
  const unmute = useCallback(() => {
    const video = videoRef.current;
    if (video) {
      video.muted = false;
      video.volume = video.volume || START_VOLUME;
    }
    setMutedByBrowser(false);
  }, []);
  useEffect(() => {
    if (!mutedByBrowser) return;
    const onFirst = () => unmute();
    document.addEventListener('pointerdown', onFirst, { once: true, capture: true });
    document.addEventListener('keydown', onFirst, { once: true, capture: true });
    return () => {
      document.removeEventListener('pointerdown', onFirst, { capture: true });
      document.removeEventListener('keydown', onFirst, { capture: true });
    };
  }, [mutedByBrowser, unmute]);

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
    // A watch was opened to look at the stream: it plays by itself, with sound at half volume. A browser
    // that only lets a page start a video muted gets it muted, and the sound comes on at the first click or key
    const playIfWatching = () => {
      if (!watchingRef.current || startAt !== null) return;
      video.play().catch(() => {
        video.muted = true;
        setMutedByBrowser(true);
        video.play().catch(() => {});
      });
    };

    if (mode === 'live' && !volumeSet.current) {
      // A stream starts with its sound on, at half volume; a quality switch keeps what was chosen
      volumeSet.current = true;
      video.muted = false;
      video.volume = START_VOLUME;
    }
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
            if (!data.fatal) return;
            // The source's codec, refused by this browser: play a quality made on the server instead
            if (!/\/q\/\d+\//.test(playerSrc) && /codec/i.test(data.details)) {
              resumeAt.current = video.currentTime;
              resumePlaying.current = !video.paused;
              setCodecRefused(true);
              return;
            }
            setPlayerError(`The preview could not be played (${data.details}).`);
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

  // Shift-dragging on the tape marks both ends at once
  const markRange = useCallback(
    (from: number, to: number) => {
      setInPoint(clamp(Math.min(from, to), 0, length));
      setOutPoint(clamp(Math.max(from, to), 0, length));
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
  // A source this browser cannot play shows its frames from the lowest quality, the quickest to make
  const lowest = qualities.length > 0 ? Math.min(...qualities) : null;
  const scrubSrc = src && !sourcePlayable ? previewAtQuality(src, lowest) : src;
  const scrubSource = useMemo<ScrubPreviewSource | null>(
    () => (mode && scrubSrc ? { mode, src: scrubSrc, token, audioOnly } : null),
    [mode, scrubSrc, token, audioOnly]
  );

  // How loud each second is, read on the server; asked again while it reads or the stream records
  const [sound, setSound] = useState<SoundLevels | null>(null);
  useEffect(() => setSound(null), [videoId]);
  useEffect(() => {
    if (!token || !src || !Number.isFinite(videoId)) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      let wait: number | null = recording ? SOUND_RECORDING_MS : null;
      try {
        const next = await getSoundLevels(token, videoId);
        if (stopped) return;
        setSound(next);
        if (next.making) wait = SOUND_MAKING_MS;
      } catch {
        // No levels: the tape shows no sound lane
      }
      if (!stopped && wait !== null) timer = setTimeout(() => void load(), wait);
    };
    void load();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [token, src, videoId, recording]);

  const blocks = useMemo<TimelineBlock[]>(
    () => [
      ...clips
        .filter((clip) => clip.status !== 'missing')
        .map((clip) => ({
          key: `clip-${clip.id}`,
          start: clip.startSeconds,
          end: clip.endSeconds,
          state: clip.status as BlockState,
          title: clip.title,
        })),
      // The one being changed shows as the selection instead
      ...queue
        .filter((item) => item.key !== editingKey)
        .map((item) => ({ key: item.key, start: item.start, end: item.end, state: 'queued' as const, title: item.title.trim() || undefined })),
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
                onVolumeChange={(event) => !event.currentTarget.muted && setMutedByBrowser(false)}
              />
              {mutedByBrowser && (
                <Button
                  size="small"
                  variant="contained"
                  color="inherit"
                  onClick={unmute}
                  className="absolute right-2 top-2"
                  startIcon={<VolumeX size={14} />}
                >
                  Turn sound on
                </Button>
              )}
            </Box>
            {playerError && (
              <Alert severity="error" className="mt-2">
                {playerError}
              </Alert>
            )}

            <Box className="mt-3 rounded-lg border border-border p-3 sm:p-4">
              <TapeTimeline
                length={length}
                blocks={blocks}
                current={current}
                inPoint={inPoint}
                outPoint={outPoint}
                cutStart={cutStart}
                recording={recording}
                onSeek={seek}
                onIn={markIn}
                onOut={markOut}
                onRange={markRange}
                preview={scrubSource}
                sound={sound}
              />

              <Box className="flex items-center gap-1.5 flex-wrap mt-3">
                <Tooltip title={paused ? 'Play (space)' : 'Pause (space)'}>
                  <Button size="small" variant="contained" color="inherit" onClick={togglePlay} aria-label={paused ? 'Play' : 'Pause'}>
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
                <span className="mx-1 h-6 w-px bg-border" aria-hidden />
                <Tooltip title="Mark the clip's start at the playhead (I)">
                  <Button size="small" variant="outlined" color="primary" onClick={() => markIn(current)} className="tabular-nums">
                    Set in · {inPoint === null ? 'not set' : formatClipTime(inPoint, true)}
                  </Button>
                </Tooltip>
                <Tooltip title="Mark the clip's end at the playhead (O)">
                  <Button size="small" variant="outlined" color="primary" onClick={() => markOut(current)} className="tabular-nums">
                    Set out · {outPoint === null ? 'not set' : formatClipTime(outPoint, true)}
                  </Button>
                </Tooltip>
                {selection && (
                  <Typography variant="caption" color="text.secondary" className="tabular-nums">
                    {formatClipTime(outPoint - inPoint, true)} marked
                  </Typography>
                )}
                <Box className="flex-1" />
                {qualities.length > 0 && (
                  <Tooltip
                    title={sourcePlayable
                      ? 'Lower qualities are made on the server as they play'
                      : `This browser cannot play the stream's ${(source?.previewCodecs ?? []).map(codecName).join(' and ') || 'video'}: it plays a quality made on the server as it plays`}
                  >
                    <Select
                      size="small"
                      value={playingHeight ?? 'source'}
                      onChange={(e) => pickQuality(e.target.value === 'source' ? null : Number(e.target.value))}
                      inputProps={{ 'aria-label': 'Preview quality' }}
                      className="min-w-[110px]"
                    >
                      {sourcePlayable && <MenuItem value="source">{sourceHeight ? `Source (${sourceHeight}p)` : 'Source'}</MenuItem>}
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
                    {atLiveEdge ? 'Live' : `Go live · −${formatClipTime(length - current)}`}
                  </Button>
                )}
              </Box>
            </Box>

            <Box className="flex items-center gap-2 flex-wrap mt-3">
              {(['in', 'out'] as const).map((which) => {
                const value = which === 'in' ? inPoint : outPoint;
                const set = which === 'in' ? markIn : markOut;
                return (
                  <Box key={which} className="flex items-center gap-1 rounded-md bg-muted px-2 py-0.5">
                    <Typography variant="caption" color="text.secondary" className="w-7">
                      {which === 'in' ? 'In' : 'Out'}
                    </Typography>
                    <Button
                      size="small"
                      variant="text"
                      color="inherit"
                      disabled={value === null}
                      onClick={() => value !== null && seek(value)}
                      className="tabular-nums min-w-[5.5rem] justify-start"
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
              <Box className="flex-1" />
              {QUICK_RANGES.map((seconds) => (
                <Tooltip key={seconds} title={`The ${seconds < 60 ? `${seconds} seconds` : `${seconds / 60} minute${seconds > 60 ? 's' : ''}`} up to the playhead`}>
                  <Button size="small" variant="outlined" color="inherit" className="rounded-full" onClick={() => lastSeconds(seconds)}>
                    Last {seconds < 60 ? `${seconds} s` : `${seconds / 60} min`}
                  </Button>
                </Tooltip>
              ))}
            </Box>

            <Typography variant="caption" color="text.secondary" component="p" className="mt-2">
              {selection
                ? `${formatClipTime(outPoint - inPoint, true)} marked. ` +
                  (exact || source.audioOnly
                    ? 'The clip starts and ends on the frames marked.'
                    : cutStart !== null && cutStart < inPoint - 0.05
                      ? `An instant cut starts at the keyframe at ${formatClipTime(cutStart, true)}, ${(inPoint - cutStart).toFixed(1)} s before the in point (hatched), so nothing marked is left out.`
                      : 'An instant cut starts at the keyframe at or just before the in point, so nothing marked is left out.')
                : 'Mark an in and an out with the buttons, the I and O keys, by dragging the tabs on the tape, or by Shift-dragging across it.'}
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
                <Tooltip title="Exact re-encodes the clip so it starts on the exact frame, which takes longer. Instant copies it as it is, from the keyframe at or before the in point.">
                  <Box role="group" aria-label="Cut" className="flex overflow-hidden rounded-md border border-border">
                    {([false, true] as const).map((value) => (
                      <button
                        key={String(value)}
                        type="button"
                        aria-pressed={exact === value}
                        onClick={() => setExact(value)}
                        className={`h-9 px-3 text-sm whitespace-nowrap ${exact === value ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                      >
                        {value
                          ? 'Exact'
                          : `Instant${cutStart !== null && inPoint !== null && cutStart < inPoint - 0.05 ? ` · from ${formatClipTime(cutStart, true)}` : ''}`}
                      </button>
                    ))}
                  </Box>
                </Tooltip>
              )}
              <FormControlLabel
                control={
                  <Switch
                    checked={cutAsIAdd}
                    onChange={(event: React.ChangeEvent<HTMLInputElement>) => setCutAsIAdd(event.target.checked)}
                  />
                }
                label="Cut as I add"
              />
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
