// Tributary: the frame and time under the pointer, above the clip editor's
// timeline, while the pointer moves over it or drags the playhead.
//
// The frame comes from a second, muted player of the same source as the
// editor's, never shown itself: each frame it seeks to is drawn on a canvas,
// since browsers paint a play button over a paused video on some systems. It is (the saved file, or the recording's preview through hls.js), so a
// frame lands on the same timeline as the playhead, a recording's parts
// included. That player is made the first time the pointer comes over the bar
// and kept; a new source is attached to it. It only reads what the editor's player
// reads: nothing is written on the server.
import React, { useEffect, useRef, useState } from 'react';
import type HlsType from 'hls.js';
import { formatClipTime, streamUrl } from './clipsApi';

export interface ScrubPreviewSource {
  mode: 'file' | 'live';
  src: string;
  token: string | null;
  // Nothing to show but the time
  audioOnly: boolean;
}

interface ScrubPreviewProps {
  source: ScrubPreviewSource | null;
  // Where the pointer is, in seconds and in pixels from the bar's left edge; null hides the preview
  hover: { seconds: number; x: number } | null;
  // The bar's width in pixels
  width: number;
  // Where its bottom sits, in pixels up from the bottom of the box it is in; above the box when not given
  bottom?: number;
}

// The longer side of the frame
const FRAME_SIZE = 176;
const DEFAULT_RATIO = 16 / 9;
// A seek this close to the frame showing is not worth asking for
const SAME_FRAME_SECONDS = 0.04;

function frameSize(ratio: number) {
  return ratio >= 1
    ? { width: FRAME_SIZE, height: Math.round(FRAME_SIZE / ratio) }
    : { width: Math.round(FRAME_SIZE * 0.75 * ratio), height: Math.round(FRAME_SIZE * 0.75) };
}

export default function ScrubPreview({ source, hover, width, bottom }: ScrubPreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // Made the first time the pointer comes over the bar, then kept
  const [active, setActive] = useState(false);
  const [ratio, setRatio] = useState(DEFAULT_RATIO);
  // A frame has been shown at least once since the source was attached
  const [hasFrame, setHasFrame] = useState(false);
  const [failed, setFailed] = useState(false);
  // The time asked for, and whether a seek is under way: moves while one runs
  // only change what is asked for, and the next seek starts when it ends
  const wanted = useRef<number | null>(null);
  const seeking = useRef(false);

  const mode = source?.mode ?? null;
  const src = source?.src ?? null;
  const token = source?.token ?? null;
  const showsFrames = Boolean(source) && !source?.audioOnly;

  useEffect(() => {
    if (hover && showsFrames) setActive(true);
  }, [hover, showsFrames]);

  const seekToWanted = () => {
    const video = videoRef.current;
    const target = wanted.current;
    if (!video || target === null || seeking.current || video.readyState < 1) return;
    if (Math.abs(video.currentTime - target) < SAME_FRAME_SECONDS && video.readyState >= 2) return;
    seeking.current = true;
    video.currentTime = target;
  };

  // The second player: attached like the editor's, without playing
  useEffect(() => {
    const video = videoRef.current;
    seeking.current = false;
    setHasFrame(false);
    setFailed(false);
    if (!active || !video || !src || !mode) return;
    let cancelled = false;
    let hls: HlsType | null = null;

    if (mode === 'live') {
      void import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return;
        if (Hls.isSupported()) {
          hls = new Hls({
            startPosition: wanted.current ?? 0,
            lowLatencyMode: false,
            // Only the segment under the pointer: it fetches more as the pointer moves
            maxBufferLength: 2,
            maxMaxBufferLength: 4,
            backBufferLength: 0,
            xhrSetup: (xhr: XMLHttpRequest) => {
              if (token) xhr.setRequestHeader('x-access-token', token);
            },
          });
          hls.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) setFailed(true);
          });
          hls.loadSource(src);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = streamUrl(src, token);
        } else {
          setFailed(true);
        }
      });
    } else {
      video.src = streamUrl(src, token);
    }

    return () => {
      cancelled = true;
      hls?.destroy();
      seeking.current = false;
      video.removeAttribute('src');
      video.load();
    };
  }, [active, mode, src, token]);

  useEffect(() => {
    if (!hover) return;
    wanted.current = hover.seconds;
    seekToWanted();
  });

  const onLoadedMetadata = () => {
    const video = videoRef.current;
    if (video && video.videoWidth > 0 && video.videoHeight > 0) setRatio(video.videoWidth / video.videoHeight);
    seekToWanted();
  };

  const onSeeked = () => {
    seeking.current = false;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (video && canvas && context && video.videoWidth > 0) {
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
    }
    setHasFrame(true);
    seekToWanted();
  };

  const onError = () => {
    seeking.current = false;
    setFailed(true);
  };

  const withFrame = showsFrames && !failed;
  const size = frameSize(ratio);
  // Just the time is about this wide
  const half = (withFrame ? size.width : 64) / 2;
  const scale = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
  const left = hover ? Math.min(Math.max(hover.x, half), Math.max(half, width - half)) : 0;

  if (!showsFrames && !hover) return null;

  return (
    <div
      data-testid="scrub-preview"
      aria-hidden
      className="absolute bottom-full mb-2 -translate-x-1/2 pointer-events-none z-10 flex flex-col items-center"
      // Taken out of the page, not only hidden, while the pointer is off the bar:
      // a video's native overlay can still paint under visibility: hidden, which
      // left a frame stuck at the bar's left edge after the player's source changed
      style={{ left, bottom, display: hover ? undefined : 'none' }}
    >
      {showsFrames && active && (
        // Kept while it fails, so a new source can be attached to it
        <div
          className="relative overflow-hidden rounded-md border-2 border-foreground bg-black shadow-lg"
          style={{ width: size.width, height: size.height, display: withFrame ? undefined : 'none' }}
        >
          {/* Only read from: never painted, so no browser can draw its play button */}
          <video
            ref={videoRef}
            data-testid="scrub-preview-video"
            muted
            playsInline
            preload="metadata"
            controls={false}
            disablePictureInPicture
            disableRemotePlayback
            tabIndex={-1}
            className="scrub-preview-video"
            style={{ display: 'none' }}
            onLoadedMetadata={onLoadedMetadata}
            onSeeked={onSeeked}
            onError={onError}
          />
          <canvas
            ref={canvasRef}
            data-testid="scrub-preview-frame"
            width={size.width * scale}
            height={size.height * scale}
            className="block h-full w-full"
            style={{ opacity: hasFrame ? 1 : 0 }}
          />
        </div>
      )}
      {hover && (
        // Over the frame's foot when there is one, so the frame sits right by the bar
        <span
          data-testid="scrub-preview-time"
          className={`whitespace-nowrap rounded-md bg-foreground px-2 py-0.5 text-xs font-bold tabular-nums text-background ${
            withFrame && active ? 'absolute bottom-1.5' : ''
          }`}
        >
          {formatClipTime(hover.seconds, true)}
        </span>
      )}
    </div>
  );
}
