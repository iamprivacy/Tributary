import React from 'react';
import { Chip, Tooltip } from '../ui';
import { cn } from '../../lib/cn';
import { platformFor, Platform } from '../../platforms';

// A dark disc keeps every brand color readable (Kick's green included) on
// light and dark themes alike
const DISC_BACKGROUND = '#111318';

interface PlatformIconProps {
  platform: string | null | undefined;
  // Disc diameter in pixels
  size?: number;
  className?: string;
  style?: React.CSSProperties;
}

// The platform's icon on a round dark disc, labelled for screen readers and
// with the platform name on hover
export function PlatformIcon({ platform, size = 20, className, style }: PlatformIconProps) {
  // Tributary: no platform means YouTube, as on channel and video rows
  const info = platformFor(platform ?? 'youtube');
  const { Icon } = info;
  return (
    <Tooltip title={info.label} placement="top">
      <span
        role="img"
        aria-label={info.label}
        data-platform={info.key}
        className={cn('inline-flex shrink-0 items-center justify-center rounded-full', className)}
        style={{
          width: size,
          height: size,
          background: DISC_BACKGROUND,
          boxShadow: '0 0 0 1.5px var(--card, #fff)',
          ...style,
        }}
      >
        <Icon size={Math.round(size * 0.58)} color={info.color} />
      </span>
    </Tooltip>
  );
}

interface PlatformAvatarBadgeProps {
  platform: string | null | undefined;
  size?: number;
  children: React.ReactNode;
}

// Wraps an avatar and pins the platform icon to its bottom-right corner
export function PlatformAvatarBadge({ platform, size = 20, children }: PlatformAvatarBadgeProps) {
  return (
    <span className="relative inline-flex shrink-0">
      {children}
      <PlatformIcon
        platform={platform}
        size={size}
        className="absolute"
        style={{ right: -2, bottom: -2 }}
      />
    </span>
  );
}

interface PlatformFilterChipsProps {
  platforms: Platform[];
  // Selected platform keys; empty means all platforms
  selected: string[];
  onChange: (selected: string[]) => void;
  className?: string;
}

// One toggle chip per platform, for filtering a list by platform
export function PlatformFilterChips({ platforms, selected, onChange, className }: PlatformFilterChipsProps) {
  if (platforms.length < 2) return null;
  const toggle = (key: string) => {
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);
  };
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)} role="group" aria-label="Filter by platform">
      {platforms.map((platform) => {
        const active = selected.includes(platform.key);
        const { Icon } = platform;
        return (
          <Chip
            key={platform.key}
            size="small"
            variant={active ? 'filled' : 'outlined'}
            color={active ? 'primary' : 'default'}
            aria-pressed={active}
            onClick={() => toggle(platform.key)}
            icon={<Icon color={active ? undefined : platform.color} />}
            label={platform.label}
          />
        );
      })}
    </div>
  );
}
