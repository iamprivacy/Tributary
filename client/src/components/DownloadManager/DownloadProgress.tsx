import React, {
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import {
  Grid,
  Typography,
  Box,
  Alert,
  AlertTitle,
  Button,
  Chip,
  Tooltip,
} from '../ui';
import { Square as StopIcon } from 'lucide-react';
import { Loader2 } from '../../lib/icons';
import { useNavigate } from 'react-router-dom';
import WebSocketContext from '../../contexts/WebSocketContext';
import { Job } from '../../types/Job';
import { groupFailuresByDiagnosis } from './failureGrouping';
import { jobTypeLabel } from '../../utils/jobTypeLabel';
import { formatBytes } from '../../utils/formatters';
import { useCurrentActivitySeed } from './hooks/useCurrentActivitySeed';
import { useSocketEvents } from '../../hooks/useSocketEvents';
import {
  DownloadProgressPayload,
  FinalSummary,
  QueueVideo,
  StructuredProgress,
  VideoCount,
} from './types';
import TerminateJobDialog from './TerminateJobDialog';
import FailedVideoLineList from './FailedVideoLineList';
import { SwitchTransition, CSSTransition } from 'react-transition-group';
import NebulaProgress, { NEBULA_SQUEEZE_MS, NebulaProgressVariant, useNebulaSqueeze } from './NebulaProgress';
import DownloadQueue, { ChannelAvatar, QueueThumbnail, useDownloadQueue } from './DownloadQueue';

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

const PROGRESS_BYTE_DECIMALS = 1;
// Before a video downloads: starting up, reading a channel's video list, looking up a video.
const LOOKUP_STATES = ['initiating', 'listing', 'preparing'];
const BUSY_STATES = ['merging', 'metadata', 'processing', 'extracting_audio', 'preparing', 'preparing_subtitles', 'processing_metadata'];
// After the download: putting the file together.
// The squeeze before the burst, the burst, and a moment of green before the card leaves.
const DONE_HOLD_MS = NEBULA_SQUEEZE_MS + 2400;
// The squeeze and the burst, without the embers: the least a finished video keeps its card inside a job.
const BURST_MS = NEBULA_SQUEEZE_MS + 1600;
const FINISHING_STATES = ['merging', 'metadata', 'processing', 'extracting_audio'];
const DOWNLOADING_STATES = ['downloading_video', 'downloading_audio', 'downloading_subtitles'];

// How long one card fades out and the next fades in.
const CARD_FADE_MS = 220;

// Follows its content's height with a transition, so a card arriving or leaving
// opens or closes its space instead of jumping what is below.
const SmoothHeight: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  useEffect(() => {
    const node = inner.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => setHeight(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="dq-smooth" style={{ height }}>
      <div ref={inner}>{children}</div>
    </div>
  );
};

interface LookupCardProps {
  headline: string;
  detail: string;
  chips?: string[];
  testId: string;
}

// The panel shown while nothing is downloading yet but work is under way.
const LookupCard: React.FC<LookupCardProps> = ({ headline, detail, chips = [], testId }) => (
  <Box
    className="p-4 rounded-[var(--radius-ui)] border border-border bg-muted/40"
    data-testid={testId}
    role="status"
  >
    <Box className="flex items-center gap-3">
      <Box className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
        <Loader2 size={18} className="animate-spin" aria-hidden />
      </Box>
      <Box className="min-w-0 flex-1">
        <Typography variant="body1" className="font-semibold" noWrap>
          {headline}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div">
          {detail}
        </Typography>
      </Box>
    </Box>
    <NebulaProgress variant="busy" thin className="mt-3" />
    {chips.length > 0 && (
      <Box className="flex flex-wrap gap-2 mt-3">
        {chips.map((chip) => (
          <Chip key={chip} label={chip} size="small" variant="outlined" />
        ))}
      </Box>
    )}
  </Box>
);
const PROGRESS_MESSAGE_TYPES = ['downloadProgress'];

interface DownloadProgressProps {
  downloadProgressRef: React.MutableRefObject<{
    index: number | null;
    message: string;
  }>;
  downloadInitiatedRef: React.MutableRefObject<boolean>;
  jobs: Job[];
  token: string | null;
}

interface ErrorDetails {
  message: string;
  code?: string;
}

// Format ETA seconds to human readable format (e.g., "2m5s", "1h5m", "45s")
export const formatEta = (seconds: number): string => {
  if (!seconds || seconds <= 0) return '';

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);

  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (secs > 0 && hours === 0) parts.push(`${secs}s`); // Only show seconds if no hours

  return parts.join('');
};

const DownloadProgress: React.FC<DownloadProgressProps> = ({
  downloadProgressRef,
  downloadInitiatedRef,
  jobs,
  token,
}) => {
  const [liveProgress, setCurrentProgress] = useState<StructuredProgress | null>(null);
  // A video that finished inside a job: its card bursts and stays done until the job moves on.
  const [finished, setFinished] = useState<{ progress: StructuredProgress; part2: boolean; played: boolean; count: VideoCount } | null>(null);
  const finishedTimer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(finishedTimer.current), []);
  const [videoCount, setVideoCount] = useState<VideoCount>({
    current: 0,
    total: 0,
    completed: 0,
    skipped: 0,
    skippedThisChannel: 0
  });
  const [finalSummary, setFinalSummary] = useState<FinalSummary | null>(null);
  const [showProgress, setShowProgress] = useState(false);
  const [errorDetails, setErrorDetails] = useState<ErrorDetails | null>(null);
  const [warningDetails, setWarningDetails] = useState<{ message: string; reason?: string } | null>(null);
  const [showTerminateDialog, setShowTerminateDialog] = useState(false);
  const [isTerminating, setIsTerminating] = useState(false);

  // Which streams of the current video are already in, so the bar knows its phase.
  const streamsRef = useRef({ key: '', video: false, any: false, part2: false });
  const state = liveProgress?.state || '';
  const videoKey = `${liveProgress?.jobId ?? ''}:${liveProgress?.youtubeId ?? ''}:${videoCount.current}`;
  // The run's closing message carries no job or video: it still belongs to the video on screen.
  const closing = state === 'complete' || state === 'warning';
  if (streamsRef.current.key !== videoKey && !closing) streamsRef.current = { key: videoKey, video: false, any: false, part2: false };
  if (state === 'downloading_video') streamsRef.current.video = true;
  if (state === 'downloading_video' || state === 'downloading_audio') streamsRef.current.any = true;

  // Before the download, steps with nothing to measure show the bar busy; after it they show it finishing.
  // A finish with a warning (a failed extra, another video in the job) still finished the video on screen.
  const liveVariant: NebulaProgressVariant = state === 'complete' || (state === 'warning' && streamsRef.current.any)
    ? 'done'
    : FINISHING_STATES.includes(state) || (streamsRef.current.any && BUSY_STATES.includes(state))
      ? 'finishing'
      : BUSY_STATES.includes(state) ? 'busy' : 'filling';
  // Once the audio follows the video, the bar keeps that look until this video is done, so nothing jumps back.
  if (state === 'downloading_audio' && streamsRef.current.video) streamsRef.current.part2 = true;

  // The finished video keeps the card until its burst has played and the live progress has left it.
  const stillOnIt = !!finished && liveProgress?.youtubeId === finished.progress.youtubeId && liveVariant === 'finishing';
  const holding = !!finished && (!finished.played || stillOnIt);
  useEffect(() => {
    if (finished && !holding) setFinished(null);
  }, [finished, holding]);
  // The card shows the finished video while it holds, otherwise the live progress.
  const currentProgress = holding ? finished!.progress : liveProgress;
  const barVariant: NebulaProgressVariant = holding ? 'done' : liveVariant;
  const audioAfterVideo = holding ? finished!.part2 : streamsRef.current.part2;
  // What the card shows now, so a payload or a queue read can tell its video just finished.
  const heroRef = useRef({ progress: liveProgress, variant: barVariant, part2: audioAfterVideo });
  heroRef.current = { progress: liveProgress, variant: barVariant, part2: audioAfterVideo };
  // The text says finished when the bar bursts, not while the hole is still squeezing.
  const squeezing = useNebulaSqueeze(barVariant);
  // The finished card keeps its own "video N of M" while the next video's count arrives.
  const countRef = useRef(videoCount);
  countRef.current = videoCount;
  const shownCount = holding ? finished!.count : videoCount;
  const finishVideo = useCallback(() => {
    const { progress, part2 } = heroRef.current;
    if (!progress) return;
    setFinished({ progress: { ...progress, state: 'complete' }, part2, played: false, count: countRef.current });
    clearTimeout(finishedTimer.current);
    finishedTimer.current = setTimeout(() => setFinished((f) => f && { ...f, played: true }), BURST_MS);
  }, []);

  const navigate = useNavigate();
  const wsContext = useContext(WebSocketContext);
  if (!wsContext) {
    throw new Error('WebSocketContext not found');
  }

  const pendingJobs = useMemo(
    () => jobs.filter((job) => job.status === 'Pending'),
    [jobs]
  );
  const activeJob = useMemo(
    () => jobs.find((job) => job.status === 'In Progress') ?? null,
    [jobs]
  );

  // Live payloads usually carry the jobType; job records cover the quiet
  // windows with no broadcasts.
  const activityLabel = useMemo(() => {
    const jobType =
      (currentProgress && showProgress ? currentProgress.downloadType : null) ||
      activeJob?.jobType ||
      pendingJobs[0]?.jobType ||
      null;
    return jobTypeLabel(jobType);
  }, [currentProgress, showProgress, activeJob, pendingJobs]);

  const overlayContent = useMemo(() => {
    if (!currentProgress) {
      return { title: '', eta: '' };
    }

    // Only hide video title when we're preparing the NEXT video (between videos)
    // All other states (subtitles, metadata processing) are for a specific video we already know
    const isPreparing = currentProgress.state === 'preparing';

    // Don't show "Unknown title" - just show empty if no title
    const title = currentProgress.videoInfo?.displayTitle || '';
    const displayTitle = (title === 'Unknown title' || title === 'Unknown Title' || isPreparing) ? '' : title;

    // Get ETA if available (hide during preparing and other non-download states)
    const showEta =
      currentProgress.state === 'downloading_video' ||
      currentProgress.state === 'downloading_audio' ||
      currentProgress.state === 'downloading_subtitles';
    const eta = currentProgress.progress?.etaSeconds;
    const formattedEta = showEta ? formatEta(eta || 0) : '';

    return {
      title: displayTitle,
      eta: formattedEta
    };
  }, [currentProgress]);

  // Derive status message from state
  const statusMessage = useMemo(() => {
    if (!currentProgress) return 'Initiating download...';

    if (currentProgress.stalled) return 'Download stalled - retrying...';

    if (squeezing) return 'Finishing up...';
    switch(currentProgress.state) {
      case 'preparing_subtitles': return 'Preparing subtitles...';
      case 'downloading_subtitles': return 'Downloading subtitles...';
      case 'downloading_video': return 'Downloading video stream...';
      case 'downloading_audio': return 'Downloading audio stream...';
      case 'downloading_thumbnail': return 'Downloading thumbnail...';
      case 'processing_metadata': return 'Processing metadata...';
      case 'merging': return 'Merging formats... this can take a while for large files';
      case 'metadata': return 'Adding metadata...';
      case 'processing': return 'Processing file... this can take a while for large files';
      case 'extracting_audio': return 'Extracting audio...';
      case 'complete': return 'Download completed';
      case 'terminated': return 'Download terminated';
      case 'error': return 'Download failed';
      default: return 'Processing...';
    }
  }, [currentProgress, squeezing]);

  // Plain words for the lookup panel, from the state and counts the server sends.
  const lookupContent = useMemo(() => {
    // Steps before the video or audio stream (subtitle files, thumbnail, metadata) are still the lookup:
    // a skipped video never flashes a card, and the card never flips back and forth before the download.
    const beforeStream = !holding && !streamsRef.current.any && !['complete', 'warning', 'terminated', 'error', 'failed'].includes(currentProgress?.state || '');
    const beforeDownload = LOOKUP_STATES.includes(currentProgress?.state || '') || beforeStream;
    if (!currentProgress || currentProgress.stalled || !beforeDownload) {
      return null;
    }
    const channel = currentProgress.currentChannelName || '';
    const page = currentProgress.listingPage || 0;
    const { current, total, skippedThisChannel } = videoCount;
    const chips: string[] = [];
    if (channel) chips.push(channel);
    if (skippedThisChannel > 0) chips.push(`${skippedThisChannel} already downloaded`);

    if (currentProgress.state === 'listing') {
      return {
        headline: channel ? `Checking ${channel} for new videos` : 'Finding the channel',
        detail: total > 0
          ? `Found ${total} recent video${total === 1 ? '' : 's'} to check`
          : page > 0 ? `Reading the video list, page ${page}` : 'Reading the video list',
        chips,
      };
    }
    if (total > 0) {
      return {
        headline: `Looking up video ${Math.min(current, total)} of ${total}`,
        detail: 'Getting the title, formats and thumbnail',
        chips,
      };
    }
    if (currentProgress.state !== 'initiating') {
      return { headline: 'Looking up the video', detail: 'Getting the title, formats and thumbnail', chips };
    }
    return { headline: 'Starting the download', detail: 'Waiting for the first details', chips };
  }, [currentProgress, videoCount, holding]);

  // Format timestamp to 12-hour format
  const formatTimestamp = (isoString?: string): string => {
    if (!isoString) return '';
    const date = new Date(isoString);
    const options: Intl.DateTimeFormatOptions = {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true
    };
    return date.toLocaleString('en-US', options);
  };

  const handleTerminate = async () => {
    setIsTerminating(true);
    try {
      const response = await fetch('/api/jobs/terminate', {
        method: 'POST',
        headers: {
          'x-access-token': token || '',
        },
      });

      if (response.ok) {
        // Success - job will update via WebSocket
      } else {
        const error = await response.json();
        alert(error.error || 'Failed to terminate job');
      }
    } catch (error) {
      console.error('Error terminating job:', error);
      alert('Error terminating job');
    } finally {
      setIsTerminating(false);
      setShowTerminateDialog(false);
    }
  };

  const applyPayload = useCallback(
    (payload: DownloadProgressPayload) => {
      // Clear previous summary if explicitly requested
      if (payload.clearPreviousSummary) {
        setFinalSummary(null);
        setErrorDetails(null);
        setWarningDetails(null);
      }

      // Check for warning messages (terminated downloads)
      if (payload.warning && payload.terminationReason) {
        setWarningDetails({
          message: payload.text || 'Download terminated',
          reason: payload.terminationReason
        });
      }

      // Check for error messages, especially cookie-related
      if (payload.error || (payload.text && payload.text.includes('Bot detection encountered'))) {
        setErrorDetails({
          message: payload.text || 'Download failed',
          code: payload.errorCode
        });
        setShowProgress(false);
      }

      // Handle enhanced structured progress with video counts
      if (payload.progress) {
        const progress = payload.progress;
        // The run's closing message names no job: keep the video on screen so its done burst plays out.
        const runClose = !progress.jobId && (progress.state === 'complete' || progress.state === 'warning');
        // The next video's lookup means the one being finished is done: burst it before the lookup card.
        if (heroRef.current.variant === 'finishing' && LOOKUP_STATES.includes(progress.state || '')) finishVideo();
        setCurrentProgress((prev) => (runClose && prev?.jobId
          ? { ...prev, state: progress.state, videoCount: progress.videoCount ?? prev.videoCount }
          : progress));
        setShowProgress(true);

        // Update video counts from the progress object (at payload level)
        if (payload.progress.videoCount) {
          setVideoCount({
            current: payload.progress.videoCount.current || 0,
            total: payload.progress.videoCount.total || 0,
            completed: payload.progress.videoCount.completed || 0,
            skipped: payload.progress.videoCount.skipped || 0,
            skippedThisChannel: payload.progress.videoCount.skippedThisChannel || 0
          });
        }

        // Clear any previous final summary when new download starts
        if (progress.state === 'initiating' || progress.state === 'downloading_video') {
          setFinalSummary(null);
          setErrorDetails(null);
          setWarningDetails(null);
        }

        // Handle completion or failure
        if (progress.state === 'complete' || progress.state === 'warning') {
          // Clear progress once the bar's done burst has played, then show the final summary
          setTimeout(() => {
            // A next video that started meanwhile keeps its card.
            if (heroRef.current.progress && heroRef.current.progress.state !== 'complete' && heroRef.current.progress.state !== 'warning') return;
            setShowProgress(false);
            setCurrentProgress(null);
            setVideoCount({ current: 0, total: 0, completed: 0, skipped: 0, skippedThisChannel: 0 });
          }, DONE_HOLD_MS);
        } else if (progress.state === 'terminated') {
          // Clear progress after a delay to show final state and allow summary to display
          setTimeout(() => {
            setShowProgress(false);
            setCurrentProgress(null);
            setVideoCount({ current: 0, total: 0, completed: 0, skipped: 0, skippedThisChannel: 0 });
          }, 2000);
        } else if (progress.state === 'failed' || progress.state === 'error') {
          // Show error state
          setShowProgress(false);
          setCurrentProgress(null);
        }
      }

      // Handle final summary
      if (payload.finalSummary) {
        setFinalSummary(payload.finalSummary);
        // Summary will persist until next download starts
      }

      // Also check for video count info in text messages for backwards compatibility
      const line = payload.text?.trim();
      if (line) {
        // Check for playlist total count: "[youtube:tab] Playlist <name>: Downloading X items of Y"
        const playlistMatch = line.match(/\[youtube:tab\].*Downloading (\d+) items of (\d+)/);
        if (playlistMatch) {
          const total = parseInt(playlistMatch[2], 10);
          setVideoCount(prev => ({ ...prev, total }));
        }

        // Check for current item: "[download] Downloading item N of Y"
        const itemMatch = line.match(/\[download\] Downloading item (\d+) of (\d+)/);
        if (itemMatch) {
          const current = parseInt(itemMatch[1], 10);
          const total = parseInt(itemMatch[2], 10);
          setVideoCount(prev => ({ ...prev, current, total }));
        }

        // Don't override server-provided counts
        // Completion tracking is handled by the server now

        // Reset on new download session
        if ((line.includes('[youtube:tab] Extracting URL:') || line.includes('[youtube] Extracting URL:')) && downloadInitiatedRef.current) {
          setVideoCount({ current: 0, total: 0, completed: 0, skipped: 0, skippedThisChannel: 0 });
          setShowProgress(true);
          setFinalSummary(null);
          downloadInitiatedRef.current = false;
        }
      }
    },
    [downloadInitiatedRef, finishVideo]
  );

  // Bumped per live broadcast; lets the seed skip probes that raced a message.
  const liveMessageGenerationRef = useRef(0);

  const processMessagesCallback = useCallback(
    (payload: DownloadProgressPayload) => {
      liveMessageGenerationRef.current += 1;
      applyPayload(payload);
    },
    [applyPayload]
  );

  // Clears progress, error, warning, and summary so a replay fully replaces them.
  const resetActivityState = useCallback(() => {
    setShowProgress(false);
    setCurrentProgress(null);
    setFinished(null);
    setVideoCount({ current: 0, total: 0, completed: 0, skipped: 0, skippedThisChannel: 0 });
    setErrorDetails(null);
    setWarningDetails(null);
    setFinalSummary(null);
  }, []);

  const reseed = useCurrentActivitySeed({ token, liveMessageGenerationRef, applyPayload, resetActivityState });
  useSocketEvents(PROGRESS_MESSAGE_TYPES, processMessagesCallback, reseed);

  const queue = useDownloadQueue(
    token,
    jobs,
    `${currentProgress?.jobId ?? ''}:${currentProgress?.youtubeId ?? ''}:${overlayContent.title}`
  );

  // The server saved the video being finished: it is done, even while yt-dlp waits before the next one.
  useEffect(() => {
    const id = liveProgress?.youtubeId;
    if (!id || heroRef.current.variant !== 'finishing') return;
    if (queue?.jobs.some((job) => job.videos.some((video) => video.id === id && video.state === 'done'))) finishVideo();
  }, [queue, liveProgress, finishVideo]);

  // The video the card at the top shows: the queue's own entry, or what the live progress knows.
  const heroVideo = useMemo((): QueueVideo => {
    const videos = queue?.jobs.flatMap((job) => job.videos) ?? [];
    const queued = (currentProgress?.youtubeId && videos.find((video) => video.id === currentProgress.youtubeId))
      || videos.find((video) => video.state === 'downloading');
    if (queued) return queued;
    const id = currentProgress?.youtubeId || null;
    return {
      id,
      url: null,
      state: 'downloading',
      title: overlayContent.title || null,
      channelId: null,
      channelName: currentProgress?.currentChannelName || currentProgress?.videoInfo?.channel || null,
      platform: 'youtube',
      thumbnail: id && YOUTUBE_ID.test(id) ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null,
      duration: null,
    };
  }, [queue, currentProgress, overlayContent.title]);
  const heroTitle = overlayContent.title ? heroVideo.title || overlayContent.title : '';
  const isDownloadingNow = DOWNLOADING_STATES.includes(currentProgress?.state || '');

  // Determine if terminate button should be shown
  const showTerminateButton = liveProgress &&
                               showProgress &&
                               liveProgress.state !== 'complete' &&
                               liveProgress.state !== 'terminated' &&
                               liveProgress.state !== 'error' &&
                               liveProgress.state !== 'failed';
  // While the hero card shows, Stop sits in its corner; otherwise (a lookup, startup) it stays in the header.
  const showHero = Boolean(currentProgress && showProgress && !lookupContent);
  const cardKind = currentProgress && showProgress
    ? (lookupContent ? 'lookup' : 'hero')
    // The waiting card looks like the lookup card, so it shares its key and does not fade into it.
    : !currentProgress && !errorDetails && (activeJob || pendingJobs.length > 0) ? 'lookup' : 'none';
  const cardRefs = useRef<Record<string, React.RefObject<HTMLDivElement>>>({});
  const cardRef = (kind: string) => (cardRefs.current[kind] ??= React.createRef<HTMLDivElement>());

  return (
    <Grid item xs={12} md={12} paddingBottom={'8px'}>
      <Box>
        <Box className="relative py-4 px-4 mb-4" style={{ borderBottom: '1px solid var(--section-divider, var(--border))' }}>
          <Typography variant="h6" component="h2" className="text-center">
            Download Progress
          </Typography>
          {activityLabel && (
            <Typography
              variant="body2"
              color="text.secondary"
              className="text-center"
              data-testid="activity-type-header"
            >
              {activityLabel}
            </Typography>
          )}
          {showTerminateButton && !showHero && (
            <Box style={{ position: 'absolute', right: 16, top: 12 }}>
              <Tooltip title="Stop the current download job">
                <Button
                  aria-label="Stop the current download job"
                  onClick={() => setShowTerminateDialog(true)}
                  disabled={isTerminating}
                  variant="contained"
                  color="error"
                  size="small"
                  startIcon={<StopIcon />}
                  className="min-w-auto sm:min-w-[120px] px-2 sm:px-4"
                >
                  <Box component="span" className="hidden sm:inline">
                    Stop Job
                  </Box>
                </Button>
              </Tooltip>
            </Box>
          )}
        </Box>

        {/* Show error if available */}
        {errorDetails && !currentProgress && (
          <Box className="px-4 pb-4">
            <Alert
              severity="error"
              action={
                errorDetails.code !== 'NO_COOKIES_FALLBACK_FAILED' &&
                errorDetails.code !== 'NO_COOKIES_FALLBACK_403' && (
                  errorDetails.code === 'COOKIES_REQUIRED' ||
                  errorDetails.code === 'COOKIES_RECOMMENDED' ||
                  errorDetails.message.includes('Bot detection') ||
                  errorDetails.message.toLowerCase().includes('cookie')
                ) ? (
                  <Button
                    color="inherit"
                    size="small"
                    onClick={() => navigate('/settings/cookies')}
                  >
                    Go to Settings
                  </Button>
                ) : undefined
              }
            >
              <AlertTitle>Download Failed</AlertTitle>
              <Typography variant="body2">
                {errorDetails.message}
              </Typography>
            </Alert>
          </Box>
        )}

        {/* Show warning if available (terminated downloads) */}
        {warningDetails && !currentProgress && !errorDetails && (
          <Box className="px-4 pb-4">
            <Alert severity="warning">
              <AlertTitle>Download Terminated</AlertTitle>
              <Typography variant="body2">
                {warningDetails.reason || warningDetails.message}
              </Typography>
            </Alert>
          </Box>
        )}

        {/* Show final summary if available */}
        {finalSummary && !currentProgress && !errorDetails && (() => {
          // Members-only skips and terminations are warning-shaped, not hard failures.
          const terminatedCount = finalSummary.totalTerminatedChannels
            ?? finalSummary.terminatedChannels?.length
            ?? 0;
          const terminationFailureCount = finalSummary.totalTerminationFailures
            ?? finalSummary.terminationFailures?.length
            ?? 0;
          const jobIssues = finalSummary.jobIssues ?? [];
          const totalAlreadyDownloaded = finalSummary.totalAlreadyDownloaded ?? 0;
          const totalNotAvailable = finalSummary.totalNotAvailable ?? 0;
          const hasIssue =
            (finalSummary.totalFailed != null && finalSummary.totalFailed > 0)
            || (finalSummary.totalAutoRetried != null && finalSummary.totalAutoRetried > 0)
            || (finalSummary.totalMembersOnly != null && finalSummary.totalMembersOnly > 0)
            || totalNotAvailable > 0
            || terminatedCount > 0
            || terminationFailureCount > 0
            || jobIssues.length > 0;
          // text-{success,warning}-foreground is meant for solid bg pairing;
          // on /10 tinted bg we want the saturated colour token itself.
          const bgClass = hasIssue ? 'bg-warning/10' : 'bg-success/10';
          const textClass = hasIssue ? 'text-warning' : 'text-success';
          const parts: string[] = [];
          if (finalSummary.totalDownloaded > 0) {
            parts.push(`✓ ${finalSummary.totalDownloaded} video${finalSummary.totalDownloaded !== 1 ? 's' : ''} downloaded`);
          }
          if (finalSummary.totalFailed && finalSummary.totalFailed > 0) {
            parts.push(`✗ ${finalSummary.totalFailed} failed`);
          }
          if (finalSummary.totalAutoRetried && finalSummary.totalAutoRetried > 0) {
            parts.push(`${finalSummary.totalAutoRetried} queued for auto-retry`);
          }
          if (finalSummary.totalMembersOnly && finalSummary.totalMembersOnly > 0) {
            parts.push(`${finalSummary.totalMembersOnly} members-only video${finalSummary.totalMembersOnly !== 1 ? 's' : ''} skipped`);
          }
          if (terminatedCount > 0) {
            parts.push(`${terminatedCount} channel${terminatedCount !== 1 ? 's' : ''} marked terminated or deleted`);
          }
          if (terminationFailureCount > 0) {
            parts.push(`${terminationFailureCount} terminated or deleted channel${terminationFailureCount !== 1 ? 's' : ''} could not be auto-disabled`);
          }
          if (totalAlreadyDownloaded > 0) {
            parts.push(`${totalAlreadyDownloaded} already downloaded`);
          }
          if (totalNotAvailable > 0) {
            parts.push(`${totalNotAvailable} not available (live, upcoming or members-only)`);
          }
          jobIssues.forEach((issue) => {
            const what = issue.status === 'Terminated' || issue.status === 'Killed'
              ? '✗ Download job terminated'
              : '✗ Download job failed';
            const why = issue.reason ? issue.reason.replace(/\.$/, '') : '';
            parts.push(why ? `${what} (${why})` : what);
          });
          // A job that ran to the end with nothing to report was only a check.
          // A stopped job did not finish looking, so it can't claim there's nothing new.
          const isQuietCheck = parts.length === 0 && !warningDetails;
          const noResultText = isQuietCheck ? 'No new videos to download' : 'No new videos downloaded';
          return (
          <Box className="px-4 pb-4">
            <Box className={`p-2 rounded-[var(--radius-ui)] text-center ${bgClass}`}>
              <Typography variant="h6" className={textClass}>
                {isQuietCheck ? 'Last check' : 'Last download'}
              </Typography>
              <Typography variant="body1" className={textClass}>
                {parts.length > 0 ? parts.join(', ') : noResultText}
              </Typography>
              <Typography variant="caption" className={`mt-1 block ${textClass}`}>
                {jobTypeLabel(finalSummary.jobType) +
                  (finalSummary.completedAt
                    ? ` • ${isQuietCheck ? 'Checked ' : ''}${formatTimestamp(finalSummary.completedAt)}`
                    : '')}
              </Typography>
              {finalSummary.lastCheckedAt && (
                <Typography variant="caption" className={`block ${textClass}`}>
                  {`Last checked ${formatTimestamp(finalSummary.lastCheckedAt)}: no new videos`}
                </Typography>
              )}
            </Box>

            {/* Show details of terminated channels if any */}
            {finalSummary.terminatedChannels && finalSummary.terminatedChannels.length > 0 && (
              <Box className="mt-4">
                <Alert severity="warning">
                  <AlertTitle>Channels Terminated or Deleted on YouTube</AlertTitle>
                  <Typography variant="body2" component="div" className="mb-1">
                    Scheduled downloads have been disabled for the following channel{finalSummary.terminatedChannels.length !== 1 ? 's' : ''}:
                  </Typography>
                  <Box className="mt-1 pl-4">
                    {finalSummary.terminatedChannels.map((channel) => (
                      <Typography
                        key={channel.channelId}
                        variant="caption"
                        component="div"
                        color="text.secondary"
                      >
                        • {channel.uploader || channel.channelId}
                      </Typography>
                    ))}
                  </Box>
                </Alert>
              </Box>
            )}

            {/* Termination-persistence failures: detected but not auto-disabled */}
            {finalSummary.terminationFailures && finalSummary.terminationFailures.length > 0 && (
              <Box className="mt-4">
                <Alert severity="warning">
                  <AlertTitle>Terminated or Deleted Channels Could Not Be Auto-Disabled</AlertTitle>
                  <Typography variant="body2" component="div" className="mb-1">
                    YouTube reported the following channel{finalSummary.terminationFailures.length !== 1 ? 's' : ''} as terminated or deleted, but Tributary could not disable scheduled downloads. Check the channel manually:
                  </Typography>
                  <Box className="mt-1 pl-4">
                    {finalSummary.terminationFailures.map((channelId) => (
                      <Typography
                        key={channelId}
                        variant="caption"
                        component="div"
                        color="text.secondary"
                      >
                        • {channelId}
                      </Typography>
                    ))}
                  </Box>
                </Alert>
              </Box>
            )}

            {/* Show details of failed videos if any */}
            {finalSummary.failedVideos && finalSummary.failedVideos.length > 0 && (
              <Box className="mt-4">
                <Alert severity="error">
                  <AlertTitle>Failed Downloads</AlertTitle>
                  {(() => {
                    const errorGroups = groupFailuresByDiagnosis(
                      finalSummary.failedVideos,
                      finalSummary.diagnoses
                    );

                    return Array.from(errorGroups.entries()).map(([groupKey, group], groupIndex) => (
                      <Box key={groupKey} className={groupIndex > 0 ? 'mt-3' : ''}>
                        <Typography variant="body2" component="div" className="font-bold">
                          {group.videos.length} video{group.videos.length !== 1 ? 's' : ''} failed:
                          {group.heading ? ` ${group.heading}` : ''}
                        </Typography>
                        {group.message && (
                          <Typography variant="body2" component="div" className="mt-1">
                            {group.message}
                          </Typography>
                        )}
                        <Typography variant="caption" color="text.secondary" component="div" className="mt-1">
                          {group.videos[0].error}
                        </Typography>

                        <Box className="mt-2 pl-4">
                          <FailedVideoLineList videos={group.videos} />
                        </Box>
                      </Box>
                    ));
                  })()}
                </Alert>
              </Box>
            )}
          </Box>
          );
        })()}

        {/* One card at a time; it fades and the space grows or shrinks instead of popping. */}
        <SmoothHeight>
        <SwitchTransition mode="out-in">
        <CSSTransition key={cardKind} nodeRef={cardRef(cardKind)} timeout={CARD_FADE_MS} classNames="dq-card">
        <div ref={cardRef(cardKind)}>
        {/* Show progress when active */}
        {currentProgress && showProgress && lookupContent && (
          <Box className="px-4 pb-4">
            <LookupCard {...lookupContent} testId="lookup-panel" />
          </Box>
        )}

        {currentProgress && showHero && (
          <Box className="px-4 pb-4">
            <Box className="dq-hero" data-testid="downloading-now">
              {showTerminateButton && (
                <Tooltip title="Stop the current download job">
                  <button
                    type="button"
                    className="dq-stop"
                    aria-label="Stop the current download job"
                    onClick={() => setShowTerminateDialog(true)}
                    disabled={isTerminating}
                  >
                    <StopIcon size={18} />
                  </button>
                </Tooltip>
              )}
              <QueueThumbnail video={{ ...heroVideo, state: 'downloading' }} />
              <Box className="min-w-0">
                <div className="dq-kicker">
                  {isDownloadingNow ? 'Downloading now' : currentProgress.state === 'complete' && !squeezing ? 'Finished' : 'Working on'}
                  {/* A channel check doesn't know its total up front, so only link jobs count */}
                  {shownCount.current > 0 && shownCount.total > 0 && !currentProgress.downloadType?.includes('Channel Downloads')
                    ? ` · video ${Math.min(shownCount.current, shownCount.total)} of ${shownCount.total}`
                    : ''}
                </div>
                {heroTitle && <div className="dq-hero-title">{heroTitle}</div>}
                {heroVideo.channelName && (
                  <div className="dq-hero-channel">
                    <ChannelAvatar channelId={heroVideo.channelId} name={heroVideo.channelName} size={24} />
                    <span>{heroVideo.channelName}</span>
                  </div>
                )}
                <NebulaProgress variant={barVariant} squeezing={squeezing} secondPart={audioAfterVideo} value={currentProgress.progress?.percent ?? 0}>
                  {/* The status gives way on a narrow bar; the ETA never does. */}
                  <Typography variant="body2" component="div" className="flex min-w-0 font-bold whitespace-nowrap">
                    <span className="truncate">{statusMessage}</span>
                    {overlayContent.eta && <span className="shrink-0">&nbsp;· <span>{`ETA ${overlayContent.eta}`}</span></span>}
                  </Typography>
                </NebulaProgress>

                {/* Show progress details for actual downloads (video, audio, subtitles) */}
                {currentProgress.progress && isDownloadingNow ? (
                  <Box className="flex justify-end mt-1 dq-hero-stats">
                    <Typography variant="caption" color="text.secondary">
                      {formatBytes(currentProgress.progress?.speedBytesPerSecond ?? 0, PROGRESS_BYTE_DECIMALS)}/s •{' '}
                      {(currentProgress.progress?.percent ?? 0).toFixed(1)}% •{' '}
                      {formatBytes(currentProgress.progress?.downloadedBytes ?? 0, PROGRESS_BYTE_DECIMALS)}
                      {currentProgress.progress?.totalBytes
                        ? ` / ${formatBytes(currentProgress.progress.totalBytes, PROGRESS_BYTE_DECIMALS)}`
                        : ''}
                    </Typography>
                  </Box>
                ) : <div className="dq-hero-stats" aria-hidden />}
              </Box>
            </Box>
          </Box>
        )}

        {/* A job is active but no live progress yet: startup, between job
            groups, or post-processing. Never claim "no activity" here. */}
        {!currentProgress && !errorDetails && (activeJob || pendingJobs.length > 0) && (
          <Box className="px-4 pb-4">
            <LookupCard
              testId="job-active-waiting"
              headline={activeJob
                ? `${jobTypeLabel(activeJob.jobType)} is running`
                : pendingJobs.length === 1
                  ? '1 download job is queued'
                  : `${pendingJobs.length} download jobs are queued`}
              detail={activeJob
                ? 'The download is still running. Progress updates will appear here shortly.'
                : 'Starting soon...'}
            />
          </Box>
        )}
        </div>
        </CSSTransition>
        </SwitchTransition>
        </SmoothHeight>

        {(activeJob || pendingJobs.length > 0) && (
          <Box className="px-4 pb-4">
            <DownloadQueue
              queue={queue}
              jobCount={(activeJob ? 1 : 0) + pendingJobs.length}
              percent={DOWNLOADING_STATES.includes(liveProgress?.state || '') ? liveProgress?.progress?.percent ?? null : null}
            />
          </Box>
        )}

        {/* Show placeholder when no activity */}
        {!currentProgress && !finalSummary && !activeJob && pendingJobs.length === 0 && (
          <Box className="px-4 pb-4">
            <Box className="p-6 text-center text-muted-foreground">
              <Typography variant="body2">
                No download activity at the moment
              </Typography>
              <Typography variant="caption" className="mt-2 block">
                Downloads will appear here when started
              </Typography>
            </Box>
          </Box>
        )}

        {/* Terminate Job Dialog */}
        <TerminateJobDialog
          open={showTerminateDialog}
          onClose={() => setShowTerminateDialog(false)}
          onConfirm={handleTerminate}
        />
      </Box>
    </Grid>
  );
};

export default DownloadProgress;
