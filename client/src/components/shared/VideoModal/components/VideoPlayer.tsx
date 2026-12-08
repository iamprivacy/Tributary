import React, { useState, useCallback, useEffect, useRef } from 'react';
import axios from 'axios';
import { Box, Typography, IconButton, Tooltip, Button } from '../../../ui';
import {
  Play as PlayArrowIcon,
  CloudOff as CloudOffIcon,
  Download as DownloadIcon,
  Block as BlockIcon,
  Info as InfoOutlinedIcon,
  Close as CloseIcon,
  WarningAmber as WarningAmberIcon,
  Lock as LockIcon,
  Trash2 as DeletedIcon,
  ExternalLink as ExternalLinkIcon,
} from '../../../../lib/icons';
import { isRemovedStatus } from '../../../../utils/videoStatus';
import { VideoModalData } from '../types';
import { videoPageLink } from '../videoPageLink'; // Tributary

export interface MembersAccessCheckControl {
  onCheck: () => void;
  loading: boolean;
  error: string | null;
}

interface VideoPlayerProps {
  video: VideoModalData;
  token: string | null;
  onDownloadClick: () => void;
  isMobile: boolean;
  // Offered on a blocked members-only video (denied, or no cookies), or on one
  // whose answer is out of date.
  membersAccessCheck?: MembersAccessCheckControl;
}

interface MembersAccessCheckButtonProps {
  control: MembersAccessCheckControl;
  label: string;
  textSx: React.CSSProperties;
}

function MembersAccessCheckButton({ control, label, textSx }: MembersAccessCheckButtonProps) {
  return (
    <>
      <Button
        size="small"
        variant="contained"
        onClick={control.onCheck}
        disabled={control.loading}
        style={{ zIndex: 2 }}
      >
        {control.loading ? 'Checking…' : label}
      </Button>
      {control.error && (
        <Typography
          variant="body2"
          role="alert"
          sx={{ fontWeight: 500, textAlign: 'center', paddingLeft: 16, paddingRight: 16, ...textSx }}
        >
          {control.error}
        </Typography>
      )}
    </>
  );
}

// Tributary: how tall a picture to watch a video that is not downloaded in
const WATCH_HEIGHTS = [360, 480, 720, 1080];
const DEFAULT_WATCH_HEIGHT = 720;
const WATCH_HEIGHT_STORAGE_KEY = 'tributary:watchHeight';

function readWatchHeight(): number {
  try {
    const stored = Number(window.localStorage.getItem(WATCH_HEIGHT_STORAGE_KEY));
    return WATCH_HEIGHTS.includes(stored) ? stored : DEFAULT_WATCH_HEIGHT;
  } catch {
    return DEFAULT_WATCH_HEIGHT;
  }
}

interface WatchButtonProps {
  onClick: () => void;
  size: number | string;
  iconSize: number | string;
}

// Tributary: plays a video from its site, beside the button that downloads it
function WatchButton({ onClick, size, iconSize }: WatchButtonProps) {
  return (
    <IconButton
      onClick={onClick}
      aria-label="Watch video"
      title="Watch now, without downloading"
      style={{
        backgroundColor: 'var(--video-modal-overlay-action-background, var(--media-overlay-background-strong))',
        color: 'var(--video-modal-overlay-action-foreground, var(--media-overlay-foreground))',
        width: size,
        height: size,
        zIndex: 2,
      }}
    >
      <PlayArrowIcon style={{ width: iconSize, height: iconSize }} />
    </IconButton>
  );
}

const DEFAULT_LANDSCAPE_ASPECT_RATIO = 16 / 9;
const DEFAULT_PORTRAIT_ASPECT_RATIO = 9 / 16;
// Labels over an arbitrary thumbnail: white with a dark shadow reads on light and dark images.
const OVERLAY_TEXT_SHADOW = '0 1px 3px rgba(0,0,0,0.9), 0 0 8px rgba(0,0,0,0.6)';
const OVERLAY_ICON_SHADOW = 'drop-shadow(0 1px 3px rgba(0,0,0,0.8))';
const FAILURE_OVERLAY_BACKGROUND = 'rgba(0, 0, 0, 0.6)';
// A phone's player is too short for the full-size icon, label, and button stacked.
const MOBILE_OVERLAY_ICON_SIZE = 32;
const MOBILE_DOWNLOAD_BUTTON_SIZE = '56px';
const MOBILE_DOWNLOAD_ICON_SIZE = '32px';

function VideoPlayer({ video, token, onDownloadClick, isMobile, membersAccessCheck }: VideoPlayerProps) {
  const [playbackStarted, setPlaybackStarted] = useState(false);
  const [streamError, setStreamError] = useState(false);
  const [infoTooltipOpen, setInfoTooltipOpen] = useState(false);
  const [streamAspectRatio, setStreamAspectRatio] = useState<number | null>(null);
  // Tributary: watching a video straight from its site, before it is downloaded
  const [watching, setWatching] = useState(false);
  const [watchReady, setWatchReady] = useState(false);
  const [watchHeight, setWatchHeight] = useState(readWatchHeight);
  // Why a stream from the site did not start, as the server tells it. The player element is
  // only told that its request failed, so the reason is asked for afterwards.
  const [failureReason, setFailureReason] = useState<string | null>(null);
  // Counts the askings, so an answer that comes back late is not shown for another video or try
  const failureAskRef = useRef(0);
  // A removed player keeps loading its endless stream until the browser drops it, holding one of
  // the server's few watch places, so the old element lets go of its stream as it goes.
  const watchElementRef = useRef<HTMLVideoElement | null>(null);
  const setWatchElement = useCallback((element: HTMLVideoElement | null) => {
    const previous = watchElementRef.current;
    if (previous && previous !== element) {
      previous.pause();
      previous.removeAttribute('src');
      previous.load();
    }
    watchElementRef.current = element;
  }, []);

  useEffect(() => {
    setPlaybackStarted(false);
    setStreamError(false);
    setInfoTooltipOpen(false);
    setStreamAspectRatio(null);
    setWatching(false);
    setWatchReady(false);
    failureAskRef.current += 1;
    setFailureReason(null);
  }, [video.youtubeId]);

  const canStream = video.isDownloaded && !isRemovedStatus(video.status);
  // Tributary: a video with no file to play can still be watched from its site
  // (a members-only one needs cookies that are not set, so it is not offered)
  const canWatch = !canStream && Boolean(token) && video.status !== 'members_only';
  const watchUrl = token
    ? `/api/videos/${encodeURIComponent(video.youtubeId)}/watch?token=${encodeURIComponent(token)}&height=${watchHeight}`
    : null;
  const playbackType: 'video' | 'audio' =
    !video.filePath && video.audioFilePath ? 'audio' : 'video';
  const streamUrl = token
    ? `/api/videos/${video.youtubeId}/stream?token=${encodeURIComponent(token)}${
        playbackType === 'audio' ? '&type=audio' : ''
      }`
    : null;

  const handlePlay = useCallback(() => {
    setPlaybackStarted(true);
  }, []);

  const handleWatch = useCallback(() => {
    failureAskRef.current += 1;
    setFailureReason(null);
    setStreamError(false);
    setWatchReady(false);
    setWatching(true);
  }, []);

  const handleWatchHeight = useCallback((height: number) => {
    setWatchHeight(height);
    setWatchReady(false);
    try {
      window.localStorage.setItem(WATCH_HEIGHT_STORAGE_KEY, String(height));
    } catch {
      // The choice only lasts until the page is closed
    }
  }, []);

  const handleStreamError = useCallback(() => {
    failureAskRef.current += 1;
    setFailureReason(null);
    setStreamError(true);
    setPlaybackStarted(false);
    setWatching(false);
  }, []);

  const handleWatchError = useCallback(() => {
    handleStreamError();
    if (!token) return;
    const asking = failureAskRef.current;
    axios
      .get<{ failure: { message?: string } | null }>(
        `/api/videos/${encodeURIComponent(video.youtubeId)}/watch-failure`,
        { params: { height: watchHeight }, headers: { 'x-access-token': token } }
      )
      .then((res) => {
        if (failureAskRef.current === asking) setFailureReason(res.data?.failure?.message || null);
      })
      .catch(() => {
        // The plain message stays
      });
  }, [handleStreamError, token, video.youtubeId, watchHeight]);

  const handleStop = useCallback(() => {
    setPlaybackStarted(false);
    setWatching(false);
  }, []);

  const handleVideoMetadata = useCallback((event: React.SyntheticEvent<HTMLVideoElement>) => {
    const { videoWidth, videoHeight } = event.currentTarget;
    if (videoWidth > 0 && videoHeight > 0) {
      setStreamAspectRatio(videoWidth / videoHeight);
    }
  }, []);

  const { href: youtubeUrl, label: openInLabel } = videoPageLink(video);
  const isPlaying = canStream && playbackStarted && streamUrl && !streamError;
  const isPlayingVideo = isPlaying && playbackType === 'video';
  const isPlayingAudio = isPlaying && playbackType === 'audio';
  const isWatching = canWatch && watching && Boolean(watchUrl) && !streamError;
  // The picture is shown once the stream has sent its first frames; until then the thumbnail stays
  const videoShown = isPlayingVideo || (isWatching && watchReady);
  const showingPlayer = Boolean(isPlaying) || isWatching;
  const fallbackAspectRatio = video.mediaType === 'short'
    ? DEFAULT_PORTRAIT_ASPECT_RATIO
    : DEFAULT_LANDSCAPE_ASPECT_RATIO;
  const displayAspectRatio = videoShown
    ? (streamAspectRatio ?? fallbackAspectRatio)
    : fallbackAspectRatio;
  const maxPlayerHeight = isMobile
    ? 'var(--video-modal-media-max-height-mobile, 52vh)'
    : 'var(--video-modal-media-max-height-desktop, 68vh)';

  return (
    <Box
      style={{
        position: 'relative',
        display: 'block',
        width: `min(100%, calc(${maxPlayerHeight} * ${displayAspectRatio}))`,
        maxWidth: '100%',
        ...(videoShown ? {} : { aspectRatio: `${displayAspectRatio}` }),
        padding: 0,
        backgroundColor: 'transparent',
        border: 'none',
        boxShadow: 'none',
        overflow: 'hidden',
        borderRadius: 'var(--video-modal-media-radius, var(--radius-ui))',
        margin: '0 auto',
        lineHeight: 0,
      }}
    >
      {/* Video element - absolutely positioned when playing */}
      {isPlayingVideo && (
        <Box
          component="video"
          data-testid="video-stream-element"
          src={streamUrl}
          controls
          autoPlay
          onError={handleStreamError}
          onLoadedMetadata={handleVideoMetadata}
          style={{
            display: 'block',
            width: '100%',
            height: 'auto',
            maxHeight: maxPlayerHeight,
            objectFit: 'cover',
            borderRadius: 'inherit',
            verticalAlign: 'top',
          }}
        />
      )}

      {/* Tributary: a video watched from its site; the stream has no length, so the player cannot skip ahead */}
      {isWatching && (
        <Box
          component="video"
          data-testid="watch-stream-element"
          key={watchUrl}
          ref={setWatchElement}
          src={watchUrl ?? undefined}
          controls
          autoPlay
          onError={handleWatchError}
          onLoadedMetadata={handleVideoMetadata}
          onPlaying={() => setWatchReady(true)}
          style={watchReady ? {
            display: 'block',
            width: '100%',
            height: 'auto',
            maxHeight: maxPlayerHeight,
            objectFit: 'cover',
            borderRadius: 'inherit',
            verticalAlign: 'top',
          } : {
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            opacity: 0,
          }}
        />
      )}

      {/* Thumbnail stays visible during audio playback - there is no video frame to show */}
      {!videoShown && (
        <Box
          component="img"
          src={video.thumbnailUrl}
          alt={video.title}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'block',
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            borderRadius: 'inherit',
          }}
        />
      )}

      {/* Audio bar overlaid on the thumbnail when playing an audio-only download */}
      {isPlayingAudio && (
        <Box
          component="audio"
          data-testid="audio-stream-element"
          src={streamUrl}
          controls
          autoPlay
          onError={handleStreamError}
          style={{
            position: 'absolute',
            bottom: 8,
            left: 8,
            width: 'calc(100% - 16px)',
            zIndex: 2,
          }}
        />
      )}

      {/* Tributary: the stream is being found; yt-dlp and ffmpeg take a few seconds to start */}
      {isWatching && !watchReady && (
        <Box
          role="status"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--video-modal-media-overlay-gradient, linear-gradient(to bottom, rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.42) 100%))',
            borderRadius: 'inherit',
            pointerEvents: 'none',
          }}
        >
          <Typography variant="body2" sx={{ color: 'white', textShadow: OVERLAY_TEXT_SHADOW }}>
            Loading stream…
          </Typography>
        </Box>
      )}

      {/* Overlay content - shown when not playing */}
      {!showingPlayer && (
        <Box
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            // A failure is words to read, so the thumbnail is dimmed more than under the buttons
            background: streamError
              ? FAILURE_OVERLAY_BACKGROUND
              : 'var(--video-modal-media-overlay-gradient, linear-gradient(to bottom, rgba(0,0,0,0.08) 0%, rgba(0,0,0,0.42) 100%))',
            gap: 8,
            borderRadius: 'inherit',
          }}
        >
          {streamError ? (
            <>
              {/* A phone's player has no room for the icon above a reason of a few lines */}
              {!(isMobile && failureReason) && (
                <CloudOffIcon size={isMobile ? MOBILE_OVERLAY_ICON_SIZE : 48} color="white" style={{ filter: OVERLAY_ICON_SHADOW }} />
              )}
              <Typography variant="body2" sx={{ color: 'white', fontWeight: 500, textShadow: OVERLAY_TEXT_SHADOW }}>
                {playbackType === 'audio' ? 'Unable to stream audio' : 'Unable to stream video'}
              </Typography>
              {failureReason && (
                <Typography
                  variant="caption"
                  data-testid="stream-failure-reason"
                  sx={{
                    color: 'white',
                    textAlign: 'center',
                    lineHeight: 1.4,
                    maxWidth: 'min(92%, 460px)',
                    marginBottom: 4,
                    textShadow: OVERLAY_TEXT_SHADOW,
                  }}
                >
                  {failureReason}
                </Typography>
              )}
              {/* Side by side: trying again here, or watching on the site. Both are solid buttons,
                  which read on any thumbnail where a coloured link could vanish */}
              <Box style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center', gap: 8, zIndex: 2 }}>
                {canWatch && (
                  <Button size="small" variant="contained" onClick={handleWatch}>
                    Try again
                  </Button>
                )}
                <Button asChild size="small" variant="contained" color="inherit">
                  <a href={youtubeUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLinkIcon size={14} aria-hidden="true" />
                    {openInLabel}
                  </a>
                </Button>
              </Box>
            </>
          ) : canStream ? (
            <IconButton
              onClick={handlePlay}
              aria-label={playbackType === 'audio' ? 'Play audio' : 'Play video'}
              style={{
                backgroundColor: 'var(--video-modal-overlay-action-background, var(--media-overlay-background-strong))',
                color: 'var(--video-modal-overlay-action-foreground, var(--media-overlay-foreground))',
                width: 'var(--video-modal-overlay-action-size, 72px)',
                height: 'var(--video-modal-overlay-action-size, 72px)',
                zIndex: 2,
              }}
            >
              <PlayArrowIcon size={Number.parseInt('48', 10)} style={{ width: 'var(--video-modal-overlay-action-icon-size, 48px)', height: 'var(--video-modal-overlay-action-icon-size, 48px)' }} />
            </IconButton>
          ) : video.status === 'ignored' ? (
            <>
              <BlockIcon size={48} color="white" />
              <Typography variant="body1" sx={{ color: 'white', fontWeight: 500 }}>
                Ignored
              </Typography>
              {canWatch && <WatchButton onClick={handleWatch} size={isMobile ? MOBILE_DOWNLOAD_BUTTON_SIZE : '72px'} iconSize={isMobile ? MOBILE_DOWNLOAD_ICON_SIZE : '40px'} />}
            </>
          ) : isRemovedStatus(video.status) ? (
            <>
              {video.status === 'deleted' ? (
                <DeletedIcon size={isMobile ? MOBILE_OVERLAY_ICON_SIZE : 48} color="white" style={{ filter: OVERLAY_ICON_SHADOW }} />
              ) : (
                <WarningAmberIcon size={isMobile ? MOBILE_OVERLAY_ICON_SIZE : 48} color="var(--warning)" style={{ filter: OVERLAY_ICON_SHADOW }} />
              )}
              <Typography variant="body1" sx={{ color: 'white', fontWeight: 600, textShadow: OVERLAY_TEXT_SHADOW }}>
                {video.status === 'deleted' ? 'File Deleted' : 'File Missing'}
              </Typography>
              <Box style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                {canWatch && <WatchButton onClick={handleWatch} size={isMobile ? MOBILE_DOWNLOAD_BUTTON_SIZE : 'var(--video-modal-overlay-download-size, 90px)'} iconSize={isMobile ? MOBILE_DOWNLOAD_ICON_SIZE : 'var(--video-modal-overlay-download-icon-size, 50px)'} />}
                <IconButton
                  onClick={onDownloadClick}
                  aria-label="Re-download video"
                  style={{
                    backgroundColor: 'var(--video-modal-overlay-action-background, var(--media-overlay-background-strong))',
                    color: 'var(--video-modal-overlay-action-foreground, var(--media-overlay-foreground))',
                    width: isMobile ? MOBILE_DOWNLOAD_BUTTON_SIZE : 'var(--video-modal-overlay-download-size, 90px)',
                    height: isMobile ? MOBILE_DOWNLOAD_BUTTON_SIZE : 'var(--video-modal-overlay-download-size, 90px)',
                    zIndex: 2,
                  }}
                >
                  <DownloadIcon
                    style={{
                      width: isMobile ? MOBILE_DOWNLOAD_ICON_SIZE : 'var(--video-modal-overlay-download-icon-size, 50px)',
                      height: isMobile ? MOBILE_DOWNLOAD_ICON_SIZE : 'var(--video-modal-overlay-download-icon-size, 50px)',
                    }}
                  />
                </IconButton>
              </Box>
            </>
          ) : video.status === 'members_only' ? (
            // Dark text + white glow stays legible on both light and dark
            // thumbnails. Hardcoded color: this label sits on top of an
            // arbitrary photo, not on themed UI background.
            <>
              <LockIcon
                size={48}
                color="#0f172a"
                style={{
                  filter:
                    'drop-shadow(0 0 4px rgba(255,255,255,0.95)) drop-shadow(0 0 10px rgba(255,255,255,0.75))',
                }}
              />
              <Typography
                variant="body1"
                sx={{
                  color: '#0f172a',
                  fontWeight: 600,
                  textShadow:
                    '0 0 4px rgba(255,255,255,0.95), 0 0 10px rgba(255,255,255,0.8), 0 0 16px rgba(255,255,255,0.55)',
                }}
              >
                Members Only
              </Typography>
              <Typography
                variant="body2"
                sx={{
                  color: '#0f172a',
                  fontWeight: 500,
                  textAlign: 'center',
                  paddingLeft: 16,
                  paddingRight: 16,
                  textShadow:
                    '0 0 4px rgba(255,255,255,0.95), 0 0 10px rgba(255,255,255,0.8), 0 0 16px rgba(255,255,255,0.55)',
                }}
              >
                {video.membersAccess === 'denied'
                  ? 'The account in your cookies is not a member of this channel'
                  : 'Add cookies from a member account in Settings to download this video'}
              </Typography>
              {/* Also offered without cookies: a video that went public is
                  only noticed by checking it again. */}
              {membersAccessCheck && (
                <MembersAccessCheckButton
                  control={membersAccessCheck}
                  label="Check again"
                  textSx={{
                    color: '#0f172a',
                    textShadow:
                      '0 0 4px rgba(255,255,255,0.95), 0 0 10px rgba(255,255,255,0.8), 0 0 16px rgba(255,255,255,0.55)',
                  }}
                />
              )}
            </>
          ) : (
            <>
              <Box style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
                {canWatch && <WatchButton onClick={handleWatch} size="var(--video-modal-overlay-download-size, 90px)" iconSize="var(--video-modal-overlay-download-icon-size, 50px)" />}
                <IconButton
                  onClick={onDownloadClick}
                  aria-label="Download video"
                  style={{
                    backgroundColor: 'var(--video-modal-overlay-action-background, var(--media-overlay-background-strong))',
                    color: 'var(--video-modal-overlay-action-foreground, var(--media-overlay-foreground))',
                    width: 'var(--video-modal-overlay-download-size, 90px)',
                    height: 'var(--video-modal-overlay-download-size, 90px)',
                    zIndex: 2,
                  }}
                >
                  <DownloadIcon style={{ width: 'var(--video-modal-overlay-download-icon-size, 50px)', height: 'var(--video-modal-overlay-download-icon-size, 50px)' }} />
                </IconButton>
              </Box>
              {/* A saved .info.json is never re-fetched, so an out-of-date answer
                  stays unchecked until the user asks. */}
              {video.membersAccess === 'unchecked' && membersAccessCheck && (
                <MembersAccessCheckButton
                  control={membersAccessCheck}
                  label="Check access"
                  textSx={{ color: 'white', textShadow: OVERLAY_TEXT_SHADOW }}
                />
              )}
            </>
          )}
        </Box>
      )}

      {/* Playback controls - shown during playback */}
      {showingPlayer && (
        <Box
          style={{
            position: 'absolute',
            top: 8,
            right: 8,
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            zIndex: 2,
          }}
        >
          {isWatching && (
            <select
              aria-label="Stream quality"
              value={watchHeight}
              onChange={(e) => handleWatchHeight(Number(e.target.value))}
              style={{
                height: 28,
                padding: '0 6px',
                borderRadius: 'var(--radius-ui)',
                border: 'none',
                fontSize: '0.75rem',
                color: 'var(--video-modal-overlay-corner-foreground, var(--media-overlay-foreground))',
                backgroundColor: 'var(--video-modal-overlay-corner-background, var(--media-overlay-background))',
              }}
            >
              {WATCH_HEIGHTS.map((height) => (
                <option key={height} value={height} style={{ color: 'black' }}>{height}p</option>
              ))}
            </select>
          )}
          {(canStream || isWatching) && !streamError && (
            <Box style={{ position: 'relative' }}>
              <IconButton
                size="small"
                onClick={() => setInfoTooltipOpen((prev) => !prev)}
                aria-label="Playback info"
                style={{
                  color: 'var(--video-modal-overlay-corner-foreground, var(--media-overlay-foreground))',
                  backgroundColor: 'var(--video-modal-overlay-corner-background, var(--media-overlay-background))',
                }}
              >
                <InfoOutlinedIcon size={16} />
              </IconButton>
              {infoTooltipOpen && (
                <Box
                  style={{
                    position: 'absolute',
                    top: 'calc(100% + 8px)',
                    right: 0,
                    width: isMobile ? 'min(240px, calc(100vw - 40px))' : '260px',
                    padding: '10px 12px',
                    borderRadius: 'var(--radius-ui)',
                    backgroundColor: 'var(--video-modal-info-bubble-background, var(--popover))',
                    color: 'var(--video-modal-info-bubble-foreground, var(--popover-foreground))',
                    border: 'var(--video-modal-info-bubble-border, 1px solid var(--border))',
                    boxShadow: 'var(--video-modal-info-bubble-shadow, var(--shadow-soft))',
                    zIndex: 3,
                  }}
                >
                  <Typography variant="caption" style={{ display: 'block', lineHeight: 1.5 }}>
                    {isWatching
                      ? `Streaming from ${openInLabel.replace(/^Open in /, '')} through your server, and not saved. You cannot skip ahead until it is downloaded.`
                      : `${playbackType === 'audio' ? 'Audio' : 'Video'} is served directly without transcoding. Playback may buffer on slow connections.`}
                  </Typography>
                </Box>
              )}
            </Box>
          )}
          <Tooltip title="Stop playback">
            <IconButton
              size="small"
              onClick={handleStop}
              aria-label="Stop playback"
              style={{
                color: 'var(--video-modal-overlay-corner-foreground, var(--media-overlay-foreground))',
                backgroundColor: 'var(--video-modal-overlay-corner-background, var(--media-overlay-background))',
              }}
            >
              <CloseIcon size={16} />
            </IconButton>
          </Tooltip>
        </Box>
      )}
    </Box>
  );
}

export default VideoPlayer;
