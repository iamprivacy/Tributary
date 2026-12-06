// Tributary: the row of frames on the clip editor's tape.
//
// The frames come from a muted player of the same source as the editor's
// (the saved file, or the recording's preview through hls.js), kept out of
// the page. It seeks to the middle of each tile in turn, nearest the
// playhead first, and keeps each frame as a small JPEG. Tiles sit on a fixed
// grid of the timeline, so as the tape slides only the new ones are read.
// Nothing is written on the server. A strip with no width (not laid out yet)
// makes no player.
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type HlsType from 'hls.js';
import { streamUrl } from './clipsApi';
import type { ScrubPreviewSource } from './ScrubPreview';

interface FrameStripProps {
  source: ScrubPreviewSource | null;
  // The time at the strip's left edge, and how many seconds it spans
  left: number;
  span: number;
  // How much of the video exists so far
  length: number;
}

// About this many pixels a tile
const TILE_WIDTH = 96;
const FRAME_WIDTH = 160;
const FRAME_HEIGHT = 90;
// Frames kept, oldest dropped first
const KEEP = 400;
// A seek that has not landed by then is given up on
const SEEK_TIMEOUT_MS = 5000;

interface Tile {
  key: string;
  start: number;
  // Where its frame is read
  at: number;
}

export function tilesFor(left: number, span: number, length: number, width: number): { tiles: Tile[]; duration: number } {
  const count = Math.max(4, Math.round(width / TILE_WIDTH));
  const duration = span / count;
  const tiles: Tile[] = [];
  if (!(duration > 0) || length <= 0) return { tiles, duration };
  const first = Math.floor(left / duration);
  for (let i = first; i <= first + count; i += 1) {
    const start = i * duration;
    if (start + duration <= 0 || start >= length) continue;
    tiles.push({ key: `${span}:${i}`, start, at: Math.min(Math.max(start + duration / 2, 0), Math.max(0, length - 0.1)) });
  }
  return { tiles, duration };
}

export default function FrameStrip({ source, left, span, length }: FrameStripProps) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // Bumped when a frame is kept, so the strip shows it
  const [, setKept] = useState(0);
  const frames = useRef(new Map<string, string>());
  const wanted = useRef<Tile[]>([]);
  const centre = useRef(0);
  const pump = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const mode = source?.mode ?? null;
  const src = source?.src ?? null;
  const token = source?.token ?? null;
  const enabled = width > 0 && Boolean(src && mode) && !source?.audioOnly;

  const { tiles, duration } = tilesFor(left, span, length, width);
  wanted.current = tiles;
  centre.current = left + span / 2;

  useEffect(() => {
    frames.current = new Map();
    setKept((n) => n + 1);
    if (!enabled || !src || !mode) return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const canvas = document.createElement('canvas');
    canvas.width = FRAME_WIDTH;
    canvas.height = FRAME_HEIGHT;
    let cancelled = false;
    let hls: HlsType | null = null;
    let busy: Tile | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const keep = (key: string, url: string) => {
      frames.current.set(key, url);
      if (frames.current.size > KEEP) frames.current.delete(frames.current.keys().next().value as string);
      setKept((n) => n + 1);
    };

    const grab = () => {
      const tile = busy;
      busy = null;
      if (timer) clearTimeout(timer);
      if (!tile || cancelled) return;
      const context = canvas.getContext('2d');
      if (!context || !video.videoWidth) return keep(tile.key, '');
      // Cover the tile, cropping what does not fit
      const scale = Math.max(FRAME_WIDTH / video.videoWidth, FRAME_HEIGHT / video.videoHeight);
      const w = video.videoWidth * scale;
      const h = video.videoHeight * scale;
      try {
        context.drawImage(video, (FRAME_WIDTH - w) / 2, (FRAME_HEIGHT - h) / 2, w, h);
        keep(tile.key, canvas.toDataURL('image/jpeg', 0.7));
      } catch {
        keep(tile.key, '');
      }
      pump.current();
    };

    pump.current = () => {
      if (cancelled || busy || video.readyState < 1) return;
      const next = wanted.current
        .filter((tile) => !frames.current.has(tile.key))
        .sort((a, b) => Math.abs(a.at - centre.current) - Math.abs(b.at - centre.current))[0];
      if (!next) return;
      busy = next;
      timer = setTimeout(() => {
        if (busy?.key === next.key) {
          busy = null;
          keep(next.key, '');
          pump.current();
        }
      }, SEEK_TIMEOUT_MS);
      if (Math.abs(video.currentTime - next.at) < 0.05 && video.readyState >= 2) grab();
      else video.currentTime = next.at;
    };

    video.addEventListener('seeked', grab);
    video.addEventListener('loadedmetadata', () => pump.current());

    if (mode === 'live') {
      void import('hls.js').then(({ default: Hls }) => {
        if (cancelled) return;
        if (Hls.isSupported()) {
          hls = new Hls({
            startPosition: 0,
            lowLatencyMode: false,
            maxBufferLength: 2,
            maxMaxBufferLength: 4,
            backBufferLength: 0,
            xhrSetup: (xhr: XMLHttpRequest) => {
              if (token) xhr.setRequestHeader('x-access-token', token);
            },
          });
          hls.loadSource(src);
          hls.attachMedia(video);
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = streamUrl(src, token);
        }
      });
    } else {
      video.src = streamUrl(src, token);
    }

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      pump.current = () => undefined;
      hls?.destroy();
      video.removeAttribute('src');
      video.load();
    };
  }, [enabled, mode, src, token]);

  // Each move of the tape may bring new tiles in
  useEffect(() => pump.current());

  const at = (seconds: number) => `${((seconds - left) / span) * 100}%`;
  return (
    <div ref={box} data-testid="tape-frames" className="absolute inset-0 overflow-hidden bg-black">
      {enabled &&
        tiles.map((tile) => {
          const frame = frames.current.get(tile.key);
          return (
            <div
              key={tile.key}
              className="absolute inset-y-0 border-r-2 border-black bg-muted bg-cover bg-center"
              style={{ left: at(tile.start), width: `${(duration / span) * 100}%`, backgroundImage: frame ? `url(${frame})` : undefined }}
            />
          );
        })}
    </div>
  );
}
