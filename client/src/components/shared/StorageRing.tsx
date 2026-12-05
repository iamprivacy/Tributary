import React, { useEffect, useState } from 'react';

// Tributary: the storage ring drawn around a channel's picture, on the channel page and the Channels page.

export type StorageKindKey = 'videos' | 'shorts' | 'streams' | 'clips' | 'mp3' | 'saved_clips';

export interface StorageKind {
  key: StorageKindKey;
  bytes: number;
  files: number;
}

export interface ChannelStorage {
  totalBytes: number;
  kinds: StorageKind[];
}

// Each kind's name, what one file of it is called, and its colour in the ring.
export const STORAGE_KINDS: Record<StorageKindKey, { label: string; one: string; many: string; color: string }> = {
  videos: { label: 'Videos', one: 'video', many: 'videos', color: '#3b82f6' },
  shorts: { label: 'Shorts', one: 'short', many: 'shorts', color: '#ec4899' },
  streams: { label: 'Live', one: 'stream', many: 'streams', color: '#f97316' },
  clips: { label: 'Clips', one: 'clip', many: 'clips', color: '#eab308' },
  mp3: { label: 'MP3', one: 'MP3 file', many: 'MP3 files', color: '#a855f7' },
  saved_clips: { label: 'Saved clips', one: 'saved clip', many: 'saved clips', color: '#10b981' },
};

// Every kind stays visible: a slice is never drawn under this share of the ring.
const MIN_SHARE = 0.03;

const GB = 1024 ** 3;
export function formatStorage(bytes: number): string {
  if (bytes >= 1024 * GB) return `${(bytes / (1024 * GB)).toFixed(2)} TB`;
  if (bytes >= 100 * GB) return `${Math.round(bytes / GB)} GB`;
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const prefersReducedMotion = () =>
  typeof window.matchMedia !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The kinds worth drawing (known, with bytes on disk) and their total. */
export function visibleKinds(storage: ChannelStorage | null | undefined): { kinds: StorageKind[]; total: number } {
  const kinds = storage?.kinds.filter((kind) => kind.bytes > 0 && STORAGE_KINDS[kind.key]) ?? [];
  return { kinds, total: kinds.reduce((sum, kind) => sum + kind.bytes, 0) };
}

/** False until the frame after `total` turns positive, so the slices animate in. */
export function useRingDrawn(total: number): boolean {
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    setDrawn(false);
    if (total <= 0) return undefined;
    const frame = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(frame);
  }, [total]);
  return drawn;
}

interface StorageRingArcsProps {
  kinds: StorageKind[];
  total: number;
  drawn: boolean;
  // Stroke width in the ring's 100-unit box.
  ringWidth: number;
  // A kind to pick out: the others fade.
  active?: StorageKindKey | null;
  className?: string;
}

/** The ring itself: a muted track with one slice per kind, filling its positioned parent. */
export function StorageRingArcs({ kinds, total, drawn, ringWidth, active = null, className }: StorageRingArcsProps) {
  const radius = 50 - ringWidth / 2;
  const circumference = 2 * Math.PI * radius;
  const shares = kinds.map((kind) => Math.max(kind.bytes / total, MIN_SHARE));
  const shareSum = shares.reduce((a, b) => a + b, 0);
  // The gap between slices keeps the same look at any ring size.
  const gap = kinds.length > 1 ? (1.6 * radius) / 45.5 : 0;
  const reduceMotion = prefersReducedMotion();
  let at = 0;

  return (
    <svg viewBox="0 0 100 100" className={className ?? 'absolute inset-0 h-full w-full -rotate-90 overflow-visible'} aria-hidden="true">
      <circle cx="50" cy="50" r={radius} fill="none" stroke="hsl(var(--muted-raw))" strokeWidth={ringWidth} />
      {kinds.map((kind, index) => {
        const length = (shares[index] / shareSum) * circumference;
        const offset = at;
        at += length;
        return (
          <circle
            key={kind.key}
            data-kind={kind.key}
            data-testid={`storage-slice-${kind.key}`}
            cx="50"
            cy="50"
            r={radius}
            fill="none"
            stroke={STORAGE_KINDS[kind.key].color}
            strokeWidth={ringWidth}
            strokeDasharray={`${drawn ? Math.max(length - gap, 0.6) : 0} ${circumference}`}
            strokeDashoffset={-offset}
            style={{
              opacity: active && active !== kind.key ? 0.28 : 1,
              transition: reduceMotion
                ? 'none'
                : `stroke-dasharray .7s cubic-bezier(.3,.7,.2,1) ${0.12 + index * 0.13}s, opacity .2s`,
            }}
          />
        );
      })}
    </svg>
  );
}

/** One line per kind, largest first: "Videos 12.1 GB · Shorts 2.0 GB". */
export function describeStorage(storage: ChannelStorage | null | undefined): string {
  const { kinds, total } = visibleKinds(storage);
  if (total <= 0) return 'Nothing on disk yet';
  const parts = kinds.map((kind) => `${STORAGE_KINDS[kind.key].label} ${formatStorage(kind.bytes)}`);
  return `${formatStorage(total)} on disk: ${parts.join(' · ')}`;
}
