import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { PlatformIcon } from '../../shared/PlatformBadge';
import { useContainerWidth } from '../../../hooks/useContainerWidth';
import { useDownloadListingsRefresh } from '../../../hooks/useDownloadListingsRefresh';
import { cn } from '../../../lib/cn';

export type StorageKindKey = 'videos' | 'shorts' | 'streams' | 'clips' | 'mp3' | 'saved_clips';

interface StorageKind {
  key: StorageKindKey;
  bytes: number;
  files: number;
}

export interface ChannelStorage {
  totalBytes: number;
  kinds: StorageKind[];
}

// Each kind's name, what one file of it is called, and its colour in the ring.
const KINDS: Record<StorageKindKey, { label: string; one: string; many: string; color: string }> = {
  videos: { label: 'Videos', one: 'video', many: 'videos', color: '#3b82f6' },
  shorts: { label: 'Shorts', one: 'short', many: 'shorts', color: '#ec4899' },
  streams: { label: 'Live', one: 'stream', many: 'streams', color: '#f97316' },
  clips: { label: 'Clips', one: 'clip', many: 'clips', color: '#eab308' },
  mp3: { label: 'MP3', one: 'MP3 file', many: 'MP3 files', color: '#a855f7' },
  saved_clips: { label: 'Saved clips', one: 'saved clip', many: 'saved clips', color: '#10b981' },
};

// Below this the ring stacks: picture on top, the channel under it.
const STACK_BELOW = 640;
// Every kind stays visible: a slice is never drawn under this share of the ring.
const MIN_SHARE = 0.03;
const RING_WIDTH = 9;
const RADIUS = 50 - RING_WIDTH / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

const GB = 1024 ** 3;
export function formatStorage(bytes: number): string {
  if (bytes >= 1024 * GB) return `${(bytes / (1024 * GB)).toFixed(2)} TB`;
  if (bytes >= 100 * GB) return `${Math.round(bytes / GB)} GB`;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const prefersReducedMotion = () =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function useChannelStorage(channelId: string | undefined, token: string | null) {
  const [storage, setStorage] = useState<ChannelStorage | null>(null);
  const channelRef = useRef(channelId);
  channelRef.current = channelId;

  const load = useCallback(async () => {
    if (!channelId) return;
    try {
      const response = await axios.get<ChannelStorage>(`/api/channels/${channelId}/storage`, {
        headers: { 'x-access-token': token || '' },
      });
      if (channelRef.current === channelId) setStorage(response.data);
    } catch {
      // The ring stays empty: the storage is extra information, not the page's job.
    }
  }, [channelId, token]);

  useEffect(() => {
    setStorage(null);
    void load();
  }, [load]);
  useDownloadListingsRefresh(load);
  return storage;
}

// Counts up to `target` once `start` is true, unless motion is reduced.
function useCountUp(target: number, start: boolean): number {
  const [value, setValue] = useState(0);
  useEffect(() => {
    if (!start) return undefined;
    if (prefersReducedMotion()) {
      setValue(target);
      return undefined;
    }
    let frame = 0;
    const began = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / 1100);
      setValue(target * (1 - Math.pow(1 - t, 3)));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, start]);
  return value;
}

interface ChannelStorageRingProps {
  channelId: string | undefined;
  token: string | null;
  platform: string | null | undefined;
  pictureSrc: string;
  // Tabs the video list below shows: their kinds filter it when clicked.
  listTabs: string[];
  onShowKind: (tab: string) => void;
  // The channel's name, buttons, chips and description, laid out for a stacked or side-by-side header.
  children: (stacked: boolean) => React.ReactNode;
}

/** The channel picture in a ring of its storage, the channel beside it and a key to the ring under that. */
function ChannelStorageRing({ channelId, token, platform, pictureSrc, listTabs, onShowKind, children }: ChannelStorageRingProps) {
  const storage = useChannelStorage(channelId, token);
  const [measureRef, width] = useContainerWidth<HTMLDivElement>();
  const stacked = width !== null && width < STACK_BELOW;
  const [active, setActive] = useState<StorageKindKey | null>(null);
  const [drawn, setDrawn] = useState(false);

  const kinds = storage?.kinds.filter((kind) => kind.bytes > 0 && KINDS[kind.key]) ?? [];
  const total = kinds.reduce((sum, kind) => sum + kind.bytes, 0);

  // The slices draw in once the numbers arrive.
  useEffect(() => {
    setDrawn(false);
    if (total <= 0) return undefined;
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, [total]);
  const counted = useCountUp(total, drawn);

  const shares = kinds.map((kind) => Math.max(kind.bytes / total, MIN_SHARE));
  const shareSum = shares.reduce((a, b) => a + b, 0);
  const gap = kinds.length > 1 ? 1.6 : 0;
  let at = 0;
  const slices = kinds.map((kind, index) => {
    const length = (shares[index] / shareSum) * CIRCUMFERENCE;
    const slice = { kind, length: Math.max(length - gap, 0.6), offset: at, index };
    at += length;
    return slice;
  });

  const activeKind = kinds.find((kind) => kind.key === active);
  const reduceMotion = prefersReducedMotion();
  const ringSize = stacked ? 190 : 200;

  const hoverProps = (key: StorageKindKey) => ({
    onMouseEnter: () => setActive(key),
    onMouseLeave: () => setActive(null),
    onFocus: () => setActive(key),
    onBlur: () => setActive(null),
  });

  const ring = (
    <div className="relative shrink-0" style={{ width: ringSize, height: ringSize }} data-testid="channel-storage-ring">
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full -rotate-90 overflow-visible" aria-hidden="true">
        <circle cx="50" cy="50" r={RADIUS} fill="none" stroke="hsl(var(--muted-raw))" strokeWidth={RING_WIDTH} />
        {slices.map(({ kind, length, offset, index }) => (
          <circle
            key={kind.key}
            data-kind={kind.key}
            cx="50"
            cy="50"
            r={RADIUS}
            fill="none"
            stroke={KINDS[kind.key].color}
            strokeWidth={RING_WIDTH}
            strokeDasharray={`${drawn ? length : 0} ${CIRCUMFERENCE}`}
            strokeDashoffset={-offset}
            style={{
              opacity: active && active !== kind.key ? 0.28 : 1,
              transition: reduceMotion
                ? 'none'
                : `stroke-dasharray .7s cubic-bezier(.3,.7,.2,1) ${0.12 + index * 0.13}s, opacity .2s`,
            }}
          />
        ))}
      </svg>
      <div
        className="absolute overflow-hidden rounded-full bg-muted"
        // clip-path, since a blurred child escapes a rounded overflow clip in Chromium
        style={{ inset: ringSize * 0.13, clipPath: 'circle(50%)' }}
      >
        <img src={pictureSrc} alt="Channel thumbnail" className="block h-full w-full object-cover" />
        {/* A band cut across the bottom of the picture: the platform, and the storage once it is known */}
        <div
          className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 whitespace-nowrap text-[13px] text-white tabular-nums"
          style={{ height: '24%', background: 'rgba(14,16,20,.78)', backdropFilter: 'blur(6px)' }}
        >
          <PlatformIcon platform={platform} size={16} />
          {storage && (
            <span data-testid="channel-storage-total">
              {total > 0 ? (
                <>
                  <b className="font-semibold" style={activeKind ? { color: KINDS[activeKind.key].color } : undefined}>
                    {formatStorage(activeKind ? activeKind.bytes : counted || total)}
                  </b>
                  <span className="sr-only"> {activeKind ? KINDS[activeKind.key].label.toLowerCase() : 'on disk'}</span>
                </>
              ) : (
                <span className="sr-only">Nothing on disk yet</span>
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  );

  const legend = kinds.length > 0 && (
    <ul
      className="grid w-full gap-0.5 text-left"
      style={{ gridTemplateColumns: stacked ? '1fr 1fr' : 'repeat(auto-fill, minmax(190px, 1fr))' }}
      aria-label="Storage by kind"
    >
      {kinds.map((kind) => {
        const info = KINDS[kind.key];
        const percent = Math.round((kind.bytes / total) * 1000) / 10;
        const body = (
          <>
            <span className="h-2.5 w-2.5 self-center rounded-[3px]" style={{ background: info.color }} />
            <span>{info.label}</span>
            <span className="font-semibold tabular-nums">{formatStorage(kind.bytes)}</span>
            <span className="col-start-2 col-end-4 text-[12.5px] text-muted-foreground">
              {kind.files} {kind.files === 1 ? info.one : info.many} · {percent}%
            </span>
          </>
        );
        const rowClass = 'grid w-full items-baseline gap-x-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-foreground transition-colors';
        // The highlight is the kind's own ring colour, faint enough to keep the text readable.
        const grid = {
          gridTemplateColumns: '10px 1fr auto',
          background: active === kind.key ? `${info.color}24` : undefined,
        };
        if (kind.key === 'saved_clips' && channelId) {
          return (
            <li key={kind.key}>
              <Link to={`/clips?channel_id=${encodeURIComponent(channelId)}`} className={cn(rowClass, 'no-underline')}
                style={grid} title="Open this channel's saved clips" {...hoverProps(kind.key)}>
                {body}
              </Link>
            </li>
          );
        }
        if (listTabs.includes(kind.key)) {
          return (
            <li key={kind.key}>
              <button type="button" className={cn(rowClass, 'cursor-pointer')} style={grid}
                onClick={() => onShowKind(kind.key)} title={`Show the downloaded ${info.label.toLowerCase()} below`}
                {...hoverProps(kind.key)}>
                {body}
              </button>
            </li>
          );
        }
        return (
          <li key={kind.key} className={rowClass} style={grid} {...hoverProps(kind.key)}>
            {body}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div
      ref={measureRef}
      className={stacked ? 'flex flex-col items-center gap-6 text-center' : 'grid items-center gap-7'}
      style={stacked ? undefined : { gridTemplateColumns: 'auto 1fr' }}
    >
      {ring}
      <div className={cn('flex min-w-0 w-full flex-col gap-3', stacked && 'items-center')}>
        {children(stacked)}
        {legend}
      </div>
    </div>
  );
}

export default ChannelStorageRing;
