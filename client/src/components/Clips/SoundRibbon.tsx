// Tributary: the sound of a stretch of video as a meter ribbon. The left
// channel rises above the middle line and the right one hangs below it, so a
// mono sound shows two matching halves. Each half is coloured up its height
// like a level meter: green while quiet, yellow as it gets loud, red at the top.
// Heights follow the stream's own range, from its quiet floor to its loudest.
import React, { useId } from 'react';

const SILENT = -60;
const SHAPE = 1.6;

// A level meter's colours, by dB: green to -18, yellow to -6, red above
const METER: [number, [number, number, number]][] = [
  [-60, [46, 160, 90]],
  [-24, [74, 201, 110]],
  [-18, [140, 214, 90]],
  [-12, [236, 210, 74]],
  [-6, [244, 150, 60]],
  [-2, [235, 72, 72]],
  [0, [235, 60, 70]],
];
export function meterColour(db: number) {
  for (let i = 1; i < METER.length; i += 1) {
    const [d1, c1] = METER[i];
    const [d0, c0] = METER[i - 1];
    if (db <= d1) {
      const f = Math.min(1, Math.max(0, (db - d0) / (d1 - d0)));
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * f)).join(',')})`;
    }
  }
  return `rgb(${METER[METER.length - 1][1].join(',')})`;
}

export interface LevelRange {
  low: number;
  high: number;
}
// The stream's quiet floor (all but the quietest 3%) and its loudest, in dB
export function levelRange(left: number[], right: number[] | null): LevelRange {
  const all = right ? left.concat(right) : left;
  if (!all.length) return { low: SILENT, high: 0 };
  const sorted = [...all].sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.03)] - 2;
  return { low, high: Math.max(low + 6, sorted[sorted.length - 1] + 1) };
}
// Height out of 1 at a level, and the level at a height
const heightOf = (db: number, { low, high }: LevelRange) =>
  Math.min(1, Math.max(0, (db - low) / (high - low))) ** SHAPE;
const levelAt = (f: number, { low, high }: LevelRange) => low + f ** (1 / SHAPE) * (high - low);

interface Point {
  at: number;
  level: number;
}
// Each point is the loudest level of the stretch it stands for, on a fixed grid so panning does not shimmer,
// lightly smoothed so the outline reads as a shape rather than as noise
export function ribbonPoints(levels: number[], step: number, from: number, to: number, count: number): Point[] {
  const per = Math.max(1, Math.round((to - from) / step / count));
  const first = Math.max(0, Math.floor(from / step / per) - 2);
  const last = Math.min(Math.ceil(levels.length / per), Math.ceil(to / step / per) + 2);
  const raw: Point[] = [];
  for (let k = first; k < last; k += 1) {
    let level = SILENT;
    const end = Math.min(levels.length, (k + 1) * per);
    for (let i = k * per; i < end; i += 1) level = Math.max(level, levels[i]);
    raw.push({ at: (k + 0.5) * per * step, level });
  }
  return raw.map((point, i) => {
    const near = [raw[i - 1], point, point, raw[i + 1]].filter(Boolean) as Point[];
    return { at: point.at, level: near.reduce((sum, p) => sum + p.level, 0) / near.length };
  });
}

const n = (value: number) => Number(value.toFixed(3));
// One half: from the middle line out to each point and back, through a smooth curve
export function halfPath(points: Point[], range: LevelRange, direction: 1 | -1) {
  if (!points.length) return '';
  const xy = points.map((p) => [p.at, 0.5 - direction * Math.max(0.012, heightOf(p.level, range) * 0.47)]);
  let d = `M${n(xy[0][0])} 0.5L${n(xy[0][0])} ${n(xy[0][1])}`;
  for (let i = 0; i < xy.length - 1; i += 1) {
    const p0 = xy[i - 1] || xy[i];
    const p1 = xy[i];
    const p2 = xy[i + 1];
    const p3 = xy[i + 2] || p2;
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return `${d}L${n(xy[xy.length - 1][0])} 0.5Z`;
}

interface SoundRibbonProps {
  left: number[];
  // Null when the sound is mono: the right half is the left one
  right: number[] | null;
  step: number;
  // The stretch shown, in seconds
  from: number;
  to: number;
  // About how many points across
  points: number;
  range: LevelRange;
  className?: string;
  testId?: string;
}

export default function SoundRibbon({ left, right, step, from, to, points, range, className, testId }: SoundRibbonProps) {
  const id = useId().replace(/:/g, '');
  const leftPoints = ribbonPoints(left, step, from, to, points);
  const rightPoints = right ? ribbonPoints(right, step, from, to, points) : leftPoints;
  // Up each half, the meter's colour at that height
  const stops = Array.from({ length: 13 }, (_, i) => i / 12);
  const gradient = (name: string, y2: number) => (
    <linearGradient id={name} gradientUnits="userSpaceOnUse" x1={from} x2={from} y1={0.5} y2={y2}>
      {stops.map((f) => (
        <stop key={f} offset={f} stopColor={meterColour(levelAt(f, range))} />
      ))}
    </linearGradient>
  );
  return (
    <svg
      data-testid={testId}
      className={className ?? 'absolute inset-0 h-full w-full pointer-events-none'}
      viewBox={`${from} 0 ${Math.max(to - from, 0.001)} 1`}
      preserveAspectRatio="none"
      aria-hidden
    >
      <defs>
        {gradient(`${id}-up`, 0.5 - 0.47)}
        {gradient(`${id}-down`, 0.5 + 0.47)}
      </defs>
      <path data-testid={testId && `${testId}-left`} d={halfPath(leftPoints, range, 1)} fill={`url(#${id}-up)`} />
      <path data-testid={testId && `${testId}-right`} d={halfPath(rightPoints, range, -1)} fill={`url(#${id}-down)`} />
      <line x1={from} x2={to} y1={0.5} y2={0.5} stroke="rgba(255,255,255,0.14)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
