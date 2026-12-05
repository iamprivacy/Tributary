import React from 'react';
import { PlatformIcon } from '../../shared/PlatformBadge';
import {
  ChannelStorage,
  StorageRingArcs,
  describeStorage,
  formatStorage,
  useRingDrawn,
  visibleKinds,
} from '../../shared/StorageRing';

interface ChannelAvatarStorageRingProps {
  // From /getchannels; missing (a pending addition, an older server) shows the picture alone.
  storage: ChannelStorage | null | undefined;
  // The ring's outer box. Width and height, or a height with an aspect ratio, so it can shrink with its card.
  style: React.CSSProperties;
  // Stroke width in the ring's 100-unit box, and the picture's inset from the ring's edge in percent.
  ringWidth?: number;
  inset?: number;
  // Cut a band across the bottom of the picture with the platform and the total, as on the channel page.
  band?: { platform: string | null | undefined; iconSize: number; fontSize: number };
  // The channel picture. It fills the space inside the ring.
  children: React.ReactNode;
}

/** Tributary: a channel picture inside the ring of its storage by kind, read at a glance on the Channels page. */
function ChannelAvatarStorageRing({ storage, style, ringWidth = 9, inset = 13, band, children }: ChannelAvatarStorageRingProps) {
  const { kinds, total } = visibleKinds(storage);
  const drawn = useRingDrawn(total);

  if (!storage) return <>{children}</>;

  const description = describeStorage(storage);
  return (
    <span
      className="relative inline-block shrink-0"
      style={style}
      title={description}
      data-testid="channel-avatar-storage-ring"
      data-total-bytes={total}
    >
      <StorageRingArcs kinds={kinds} total={total} drawn={drawn} ringWidth={ringWidth} />
      <span className="absolute flex items-center justify-center" style={{ inset: `${inset}%` }}>
        {children}
        {band && (
          <span
            className="pointer-events-none absolute inset-0 overflow-hidden rounded-full"
            style={{ clipPath: 'circle(50%)' }}
          >
            <span
              className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 whitespace-nowrap text-white tabular-nums"
              style={{
                height: '24%',
                fontSize: band.fontSize,
                background: 'rgba(14,16,20,.78)',
                backdropFilter: 'blur(6px)',
              }}
            >
              <PlatformIcon platform={band.platform} size={band.iconSize} />
              {total > 0 && <b className="font-semibold" data-testid="channel-avatar-storage-total">{formatStorage(total)}</b>}
            </span>
          </span>
        )}
      </span>
      <span className="sr-only">{description}</span>
    </span>
  );
}

export default ChannelAvatarStorageRing;
