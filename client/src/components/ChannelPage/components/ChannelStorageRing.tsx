import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { Link } from 'react-router-dom';
import { PlatformIcon } from '../../shared/PlatformBadge';
import { useContainerWidth } from '../../../hooks/useContainerWidth';
import { useDownloadListingsRefresh } from '../../../hooks/useDownloadListingsRefresh';
import { cn } from '../../../lib/cn';
import {
  ChannelStorage,
  STORAGE_KINDS,
  StorageKindKey,
  StorageRingArcs,
  formatStorage,
  prefersReducedMotion,
  useRingDrawn,
  visibleKinds,
} from '../../shared/StorageRing';

export { formatStorage };
export type { ChannelStorage, StorageKindKey };

const KINDS = STORAGE_KINDS;

// Below this the ring stacks: picture on top, the channel under it.
const STACK_BELOW = 640;
const RING_WIDTH = 9;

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

  const { kinds, total } = visibleKinds(storage);

  // The slices draw in once the numbers arrive.
  const drawn = useRingDrawn(total);
  const counted = useCountUp(total, drawn);

  const activeKind = kinds.find((kind) => kind.key === active);
  const ringSize = stacked ? 190 : 200;

  const hoverProps = (key: StorageKindKey) => ({
    onMouseEnter: () => setActive(key),
    onMouseLeave: () => setActive(null),
    onFocus: () => setActive(key),
    onBlur: () => setActive(null),
  });

  const ring = (
    <div className="relative shrink-0" style={{ width: ringSize, height: ringSize }} data-testid="channel-storage-ring">
      <StorageRingArcs kinds={kinds} total={total} drawn={drawn} ringWidth={RING_WIDTH} active={active} />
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
