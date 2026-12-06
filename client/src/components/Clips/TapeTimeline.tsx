// Tributary: the clip editor's timeline, as a tape.
//
// On top, the whole stream: every clip, the marks, the stretch the tape shows
// and the playhead; press or drag on it to jump. Below it, the tape: a few
// minutes of frames sliding under a playhead fixed in the middle. Drag the tape
// to move through the video, scroll over it to scrub, press a spot to go there,
// drag the in and out tabs to trim, or Shift-drag to mark a range. Over either
// bar the frame and time under the pointer show above it. Under the frames, how
// loud each moment is (read on the server), with the loudest stretches marked.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Typography } from '../ui';
import { formatClipTime, type SoundLevels } from './clipsApi';
import FrameStrip from './FrameStrip';
import ScrubPreview, { type ScrubPreviewSource } from './ScrubPreview';

export type BlockState = 'queued' | 'making' | 'ready' | 'failed';

// A clip on the timeline: queued in this browser, or made (or being made) on the server
export interface TimelineBlock {
  key: string;
  start: number;
  end: number;
  state: BlockState;
  title?: string;
}

// Faint fill and a coloured top edge per state. Queued ones are dashed all round, since not cut yet;
// being made pulses. Some themes give these colours close hues, so the shape tells them apart too.
const BLOCK_STYLE: Record<BlockState, string> = {
  queued: 'bg-warning/10 border-2 border-dashed border-warning',
  making: 'bg-info/15 border-t-[3px] border-info animate-pulse',
  ready: 'bg-success/15 border-t-[3px] border-success',
  failed: 'bg-destructive/15 border-t-[3px] border-destructive',
};
const OVERVIEW_STYLE: Record<BlockState, string> = {
  queued: 'border-2 border-dashed border-warning',
  making: 'bg-info animate-pulse',
  ready: 'bg-success',
  failed: 'bg-destructive',
};

// How much the tape shows, in seconds
export const TAPE_SPANS = [60, 360, 1800];
const TAPE_SPAN_KEY = 'clipTapeSpan';
const readSpan = () => {
  const saved = Number(localStorage.getItem(TAPE_SPAN_KEY));
  return TAPE_SPANS.includes(saved) ? saved : 360;
};
// A press that moves less than this is a click, not a drag
const CLICK_PIXELS = 4;
// How near a tab a press grabs it, in pixels
const GRAB_PIXELS = 10;

// The sound lane is a waveform of about this many points across the tape and across the whole stream
const TAPE_POINTS = 700;
const OVERVIEW_POINTS = 900;
const SILENT = -60;
// The loudest tenth of the stream is marked loud, but never anything quieter than this
const LOUD_SHARE = 0.1;
const LOUD_FLOOR = -35;

// Each point is the loudest level of the stretch it stands for, on a fixed grid so panning does not shimmer
interface WavePoint {
  at: number;
  level: number;
}
function wave(levels: number[], step: number, from: number, to: number, points: number): WavePoint[] {
  const per = Math.max(1, Math.round((to - from) / step / points));
  const first = Math.max(0, Math.floor(from / step / per) - 1);
  const last = Math.min(Math.ceil(levels.length / per), Math.ceil(to / step / per) + 1);
  const out: WavePoint[] = [];
  for (let k = first; k < last; k += 1) {
    let level = SILENT;
    const end = Math.min(levels.length, (k + 1) * per);
    for (let i = k * per; i < end; i += 1) level = Math.max(level, levels[i]);
    out.push({ at: (k + 0.5) * per * step, level });
  }
  return out;
}
// Half the height of the wave at a level, out of 0.5: louder is taller, on the dB scale
const amplitude = (level: number) => Math.max(0.015, ((level - SILENT) / -SILENT) * 0.48);
// A closed shape mirrored about the middle; keep limits which levels show (the rest lie flat)
function wavePath(points: WavePoint[], keep: (level: number) => boolean = () => true) {
  if (!points.length) return '';
  const half = (p: WavePoint) => (keep(p.level) ? amplitude(p.level) : 0);
  const top = points.map((p, i) => `${i ? 'L' : 'M'}${p.at.toFixed(2)} ${(0.5 - half(p)).toFixed(3)}`);
  const bottom = points.slice().reverse().map((p) => `L${p.at.toFixed(2)} ${(0.5 + half(p)).toFixed(3)}`);
  return `${top.join('')}${bottom.join('')}Z`;
}

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const tickStep = (span: number) => STEPS.find((step) => span / step <= 7) ?? 3600;

interface Hover {
  seconds: number;
  // From the left edge of the box the preview sits in, and that box's width, in pixels
  x: number;
  width: number;
  // Which bar it is over
  on: 'overview' | 'tape';
}

interface TapeTimelineProps {
  length: number;
  blocks: TimelineBlock[];
  current: number;
  inPoint: number | null;
  outPoint: number | null;
  // Where an instant cut really starts, when it differs from the in point
  cutStart: number | null;
  recording: boolean;
  onSeek: (seconds: number) => void;
  onIn: (seconds: number) => void;
  onOut: (seconds: number) => void;
  onRange: (from: number, to: number) => void;
  // What the frames are read from; null shows only times
  preview: ScrubPreviewSource | null;
  // How loud each second is; null shows no sound lane
  sound?: SoundLevels | null;
}

const Swatch = ({ className, label }: { className: string; label: string }) => (
  <span className="inline-flex items-center gap-1">
    <span className={`inline-block h-2.5 w-2.5 rounded-sm ${className}`} />
    {label}
  </span>
);

export default function TapeTimeline({
  length, blocks, current, inPoint, outPoint, cutStart, recording, onSeek, onIn, onOut, onRange, preview, sound = null,
}: TapeTimelineProps) {
  const [span, setSpan] = useState(readSpan);
  const [hover, setHover] = useState<Hover | null>(null);
  const [panning, setPanning] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const overview = useRef<HTMLDivElement>(null);
  const tape = useRef<HTMLDivElement>(null);
  const drag = useRef<{ kind: 'pan' | 'in' | 'out' | 'range'; x: number; from: number; moved: boolean } | null>(null);
  const overviewDrag = useRef(false);

  const pickSpan = (seconds: number) => {
    setSpan(seconds);
    localStorage.setItem(TAPE_SPAN_KEY, String(seconds));
  };

  const left = current - span / 2;
  const on = (seconds: number) => `${((seconds - left) / span) * 100}%`;
  const whole = (seconds: number) => `${length > 0 ? clamp((seconds / length) * 100, 0, 100) : 0}%`;

  // The box the preview sits in: the overview and the tape both
  const pointAt = (clientX: number, bar: HTMLDivElement, seconds: number, where: Hover['on']) => {
    const box = holder.current?.getBoundingClientRect();
    const rect = bar.getBoundingClientRect();
    const boxLeft = box && box.width > 0 ? box.left : rect.left;
    const boxWidth = box && box.width > 0 ? box.width : rect.width;
    setHover({ seconds, x: clamp(clientX - boxLeft, 0, boxWidth), width: boxWidth, on: where });
  };

  // The overview: the whole video, left to right
  const overviewTime = (clientX: number) => {
    const rect = overview.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || length <= 0) return 0;
    return clamp(((clientX - rect.left) / rect.width) * length, 0, length);
  };

  // The tape: the playhead in the middle
  const tapeTime = (clientX: number) => {
    const rect = tape.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return clamp(current, 0, length);
    return clamp(left + ((clientX - rect.left) / rect.width) * span, 0, length);
  };
  const near = (clientX: number, seconds: number | null) => {
    const rect = tape.current?.getBoundingClientRect();
    if (seconds === null || !rect || rect.width === 0) return false;
    return Math.abs(rect.left + ((seconds - left) / span) * rect.width - clientX) <= GRAB_PIXELS;
  };

  const isOver = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
  };
  // A touch has no hover: its preview goes when the finger lifts
  const leaveIfOff = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'mouse' || !isOver(event)) setHover(null);
  };

  // Scrolling over the tape scrubs; React's wheel handler cannot stop the page scrolling
  const scrub = useRef({ current, span, length, onSeek });
  scrub.current = { current, span, length, onSeek };
  useEffect(() => {
    const el = tape.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const { current: now, span: shown, length: total, onSeek: seek } = scrub.current;
      if (el.clientWidth === 0) return;
      event.preventDefault();
      seek(clamp(now + ((event.deltaY + event.deltaX) / el.clientWidth) * shown * 0.5, 0, total));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const selection = inPoint !== null && outPoint !== null;
  const counts = blocks.reduce<Record<BlockState, number>>(
    (total, block) => ({ ...total, [block.state]: total[block.state] + 1 }),
    { ready: 0, making: 0, queued: 0, failed: 0 }
  );
  const summary = [
    `${counts.ready} ready`,
    counts.making ? `${counts.making} being made` : '',
    counts.queued ? `${counts.queued} queued` : '',
    counts.failed ? `${counts.failed} failed` : '',
  ].filter(Boolean).join(' · ');

  const step = tickStep(span);
  const ticks: number[] = [];
  for (let s = Math.ceil(left / step) * step; s <= left + span; s += step) if (s >= 0) ticks.push(s);

  const shown = (seconds: number) => seconds >= left && seconds <= left + span;

  // Loud is the loudest tenth of what has been read so far
  const levels = useMemo(() => sound?.levels ?? [], [sound]);
  const levelStep = sound?.step || 1;
  const loud = useMemo(() => {
    if (!levels.length) return 0;
    const sorted = [...levels].sort((a, b) => a - b);
    return Math.max(LOUD_FLOOR, sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * (1 - LOUD_SHARE)))]);
  }, [levels]);
  const isLoud = (level: number) => level >= loud;
  const tapeWave = wave(levels, levelStep, left, left + span, TAPE_POINTS);
  // A label over the start of each loud stretch the tape shows, spaced apart, ignoring blips shorter than a second
  const loudLabels: number[] = [];
  {
    let runStart: number | null = null;
    tapeWave.forEach((point, i) => {
      if (isLoud(point.level)) {
        if (runStart === null) runStart = point.at;
      } else runStart = null;
      const next = tapeWave[i + 1];
      const ends = runStart !== null && (!next || !isLoud(next.level));
      const lastLabel = loudLabels[loudLabels.length - 1];
      if (ends && runStart !== null && point.at - runStart >= Math.min(1, span / 120)
        && (lastLabel === undefined || runStart - lastLabel >= span / 8)) {
        loudLabels.push(Math.max(runStart, left));
      }
    });
  }
  const overviewWave = useMemo(
    () => (length > 0 ? wave(levels, levelStep, 0, length, OVERVIEW_POINTS) : []),
    [levels, levelStep, length]
  );
  const soundLane = sound !== null;
  // The preview sits over the tape's top when the pointer is on it
  const tapeTop = tape.current && holder.current ? holder.current.clientHeight - tape.current.offsetTop : undefined;
  const hoverOnTape = hover?.on === 'tape' && !panning;

  return (
    <Box className="select-none">
      <Box className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground">Whole stream</span>
        <span data-testid="timeline-summary">{summary}</span>
        <Box className="flex-1" />
        <span className="tabular-nums">0:00 → {formatClipTime(length)}</span>
        {recording && <span className="font-semibold text-destructive">● Live</span>}
      </Box>

      <div ref={holder} className="relative">
        <div
          ref={overview}
          role="slider"
          aria-label="Whole stream"
          aria-valuemin={0}
          aria-valuemax={Math.round(length)}
          aria-valuenow={Math.round(current)}
          aria-valuetext={formatClipTime(current)}
          tabIndex={-1}
          data-testid="timeline-overview"
          className="relative mt-1.5 h-7 cursor-pointer touch-none rounded-md bg-muted"
          onPointerDown={(event) => {
            if (event.button > 0 || length <= 0) return;
            overviewDrag.current = true;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            const seconds = overviewTime(event.clientX);
            onSeek(seconds);
            pointAt(event.clientX, event.currentTarget, seconds, 'overview');
          }}
          onPointerMove={(event) => {
            const seconds = overviewTime(event.clientX);
            if (overviewDrag.current) onSeek(seconds);
            if (overviewDrag.current || event.pointerType === 'mouse') pointAt(event.clientX, event.currentTarget, seconds, 'overview');
          }}
          onPointerUp={(event) => {
            overviewDrag.current = false;
            leaveIfOff(event);
          }}
          onPointerCancel={() => {
            overviewDrag.current = false;
            setHover(null);
          }}
          onPointerLeave={() => !overviewDrag.current && setHover(null)}
        >
          {overviewWave.length > 0 && (
            <svg
              data-testid="timeline-overview-sound"
              className="absolute inset-0 h-full w-full pointer-events-none"
              viewBox={`0 0 ${Math.max(length, 1)} 1`}
              preserveAspectRatio="none"
              aria-hidden
            >
              <path d={wavePath(overviewWave)} className="fill-foreground/20" />
              <path d={wavePath(overviewWave, isLoud)} className="fill-warning/60" />
            </svg>
          )}
          {blocks.map((block) => (
            <div
              key={block.key}
              className={`absolute inset-y-0 pointer-events-none rounded-sm ${OVERVIEW_STYLE[block.state]}`}
              style={{ left: whole(block.start), width: `max(3px, calc(${whole(block.end)} - ${whole(block.start)}))` }}
            />
          ))}
          {selection && (
            <div
              className="absolute inset-y-0 pointer-events-none rounded-sm bg-primary"
              style={{ left: whole(inPoint), width: `max(3px, calc(${whole(outPoint)} - ${whole(inPoint)}))` }}
            />
          )}
          {length > 0 && (
            // The stretch the tape shows
            <div
              data-testid="timeline-window"
              className="absolute -inset-y-0.5 pointer-events-none rounded border-2 border-foreground bg-foreground/10"
              style={{ left: whole(left), width: `max(6px, calc(${whole(left + span)} - ${whole(left)}))` }}
            />
          )}
          <div className="absolute -inset-y-1 w-0.5 -ml-px pointer-events-none bg-foreground" style={{ left: whole(current) }} />
          {recording && <div className="absolute inset-y-0 right-0 w-1 rounded-r-md pointer-events-none bg-destructive" />}
        </div>

        <Box className="mt-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-semibold text-foreground">Tape</span>
          <span>Drag it, or scroll over it</span>
          <Box className="flex-1" />
          {TAPE_SPANS.map((seconds) => (
            <button
              key={seconds}
              type="button"
              aria-pressed={span === seconds}
              onClick={() => pickSpan(seconds)}
              className={`h-7 rounded-full border px-2.5 text-xs ${
                span === seconds ? 'border-primary bg-primary/15 text-foreground' : 'border-border text-foreground hover:bg-muted'
              }`}
            >
              {seconds / 60} min
            </button>
          ))}
        </Box>

        <div
          ref={tape}
          role="slider"
          aria-label="Tape"
          aria-valuemin={0}
          aria-valuemax={Math.round(length)}
          aria-valuenow={Math.round(current)}
          aria-valuetext={formatClipTime(current)}
          tabIndex={-1}
          data-testid="timeline-tape"
          className={`relative mt-9 touch-none ${panning ? 'cursor-grabbing' : 'cursor-grab'}`}
          onPointerDown={(event) => {
            if (event.button > 0 || length <= 0) return;
            const kind = near(event.clientX, outPoint) ? 'out' : near(event.clientX, inPoint) ? 'in' : event.shiftKey ? 'range' : 'pan';
            const from = kind === 'pan' ? current : tapeTime(event.clientX);
            drag.current = { kind, x: event.clientX, from, moved: false };
            event.currentTarget.setPointerCapture?.(event.pointerId);
            if (kind === 'pan') setPanning(true);
            else pointAt(event.clientX, event.currentTarget, from, 'tape');
          }}
          onPointerMove={(event) => {
            const d = drag.current;
            const seconds = tapeTime(event.clientX);
            if (d) {
              if (Math.abs(event.clientX - d.x) > CLICK_PIXELS) d.moved = true;
              if (d.kind === 'pan') {
                const width = event.currentTarget.getBoundingClientRect().width || 1;
                if (d.moved) onSeek(clamp(d.from - ((event.clientX - d.x) / width) * span, 0, length));
                return;
              }
              if (d.kind === 'in') onIn(seconds);
              else if (d.kind === 'out') onOut(seconds);
              else onRange(d.from, seconds);
            }
            if (d || event.pointerType === 'mouse') pointAt(event.clientX, event.currentTarget, seconds, 'tape');
          }}
          onPointerUp={(event) => {
            const d = drag.current;
            drag.current = null;
            setPanning(false);
            // A press without a drag goes to the spot pressed
            if (d?.kind === 'pan' && !d.moved) onSeek(tapeTime(event.clientX));
            leaveIfOff(event);
          }}
          onPointerCancel={() => {
            drag.current = null;
            setPanning(false);
            setHover(null);
          }}
          onPointerLeave={() => !drag.current && setHover(null)}
        >
          <div className="relative h-5 overflow-hidden border-b border-border">
            {ticks.map((seconds) => (
              <span
                key={seconds}
                className="absolute bottom-0 h-full border-l border-border pl-1 text-[11px] leading-4 tabular-nums text-muted-foreground"
                style={{ left: on(seconds) }}
              >
                {formatClipTime(seconds)}
              </span>
            ))}
          </div>

          <div className="relative mt-1.5 h-16 overflow-hidden rounded-md bg-black">
            {preview?.audioOnly ? (
              <div className="absolute inset-0 flex items-center justify-center bg-muted text-xs text-muted-foreground">Audio only</div>
            ) : (
              <FrameStrip source={preview} left={left} span={span} length={length} />
            )}
            {left < 0 && <div className="absolute inset-y-0 left-0 bg-background/85" style={{ width: on(0) }} />}
            {left + span > length && (
              <div className="absolute inset-y-0 right-0 flex items-center bg-background/85 pl-2 text-xs text-muted-foreground" style={{ left: on(length) }}>
                {recording ? 'Not recorded yet' : 'End'}
              </div>
            )}
            {blocks.map((block) =>
              block.end < left || block.start > left + span ? null : (
                <div
                  key={block.key}
                  data-testid={`timeline-block-${block.state}`}
                  className={`absolute inset-y-0 pointer-events-none overflow-hidden ${BLOCK_STYLE[block.state]}`}
                  style={{ left: on(block.start), width: `max(3px, calc(${on(block.end)} - ${on(block.start)}))` }}
                >
                  {block.title && (
                    <span className="absolute left-1.5 top-1 whitespace-nowrap text-[11px] font-semibold text-white [text-shadow:0_1px_2px_#000]">
                      {block.title}
                    </span>
                  )}
                </div>
              )
            )}
            {cutStart !== null && inPoint !== null && cutStart < inPoint && (
              // The extra an instant cut keeps before the in point
              <div
                className="absolute inset-y-0 pointer-events-none bg-[repeating-linear-gradient(135deg,hsl(var(--primary)/0.6)_0_3px,transparent_3px_6px)]"
                style={{ left: on(cutStart), width: `calc(${on(inPoint)} - ${on(cutStart)})` }}
              />
            )}
            {selection && (
              <div
                data-testid="timeline-selection"
                className="absolute inset-y-0 pointer-events-none border-y-[3px] border-primary bg-primary/25"
                style={{ left: on(inPoint), width: `calc(${on(outPoint)} - ${on(inPoint)})` }}
              />
            )}
            {hoverOnTape && hover && (
              <div data-testid="timeline-hover" className="absolute inset-y-0 w-px pointer-events-none bg-foreground/60" style={{ left: on(hover.seconds) }} />
            )}
          </div>

          {soundLane && (
            <div data-testid="timeline-sound" className="relative mt-1 h-12 overflow-hidden rounded-md bg-muted/60">
              <svg
                className="absolute inset-0 h-full w-full pointer-events-none"
                viewBox={`${left} 0 ${span} 1`}
                preserveAspectRatio="none"
                aria-hidden
              >
                <line x1={left} x2={left + span} y1={0.5} y2={0.5} className="stroke-border" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                <path data-testid="timeline-wave" d={wavePath(tapeWave)} className="fill-muted-foreground/70" />
                <path data-testid="timeline-wave-loud" d={wavePath(tapeWave, isLoud)} className="fill-warning" />
              </svg>
              {loudLabels.map((seconds) => (
                <span
                  key={seconds}
                  data-testid="timeline-loud"
                  className="absolute top-0.5 ml-0.5 pointer-events-none text-[10px] font-semibold leading-3 text-warning"
                  style={{ left: on(seconds) }}
                >
                  Loud
                </span>
              ))}
              {!levels.length && (
                <div className="absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground">
                  {sound?.making ? 'Reading the sound…' : sound?.complete ? 'No sound' : 'Sound comes in as it records'}
                </div>
              )}
              {left < 0 && <div className="absolute inset-y-0 left-0 bg-background/85" style={{ width: on(0) }} />}
              {selection && (
                <div
                  className="absolute inset-y-0 pointer-events-none border-x-2 border-primary bg-primary/15"
                  style={{ left: on(inPoint), width: `calc(${on(outPoint)} - ${on(inPoint)})` }}
                />
              )}
              <span className="absolute bottom-0.5 left-1.5 pointer-events-none text-[10px] uppercase tracking-wide text-muted-foreground">
                Sound
              </span>
            </div>
          )}

          {inPoint !== null && shown(inPoint) && (
            <div
              data-testid="timeline-in"
              title={`In ${formatClipTime(inPoint, true)}`}
              className="absolute bottom-0 top-5 w-2.5 -translate-x-full cursor-ew-resize rounded-l-md bg-primary"
              style={{ left: on(inPoint) }}
            />
          )}
          {outPoint !== null && shown(outPoint) && (
            <div
              data-testid="timeline-out"
              title={`Out ${formatClipTime(outPoint, true)}`}
              className="absolute bottom-0 top-5 w-2.5 cursor-ew-resize rounded-r-md bg-primary"
              style={{ left: on(outPoint) }}
            />
          )}
          <div className="absolute -top-1 bottom-0 left-1/2 w-0.5 -ml-px pointer-events-none bg-foreground" />
          <div
            data-testid="timeline-time"
            className="absolute bottom-full left-1/2 mb-0.5 -translate-x-1/2 pointer-events-none whitespace-nowrap rounded-md bg-foreground px-2 py-0.5 text-xs font-bold tabular-nums text-background"
          >
            {formatClipTime(current, true)}
          </div>
        </div>

        <ScrubPreview
          source={preview}
          hover={hover && (hover.on === 'overview' || hoverOnTape) ? hover : null}
          width={hover?.width ?? 0}
          bottom={hover?.on === 'tape' ? tapeTop : undefined}
        />
      </div>

      {(blocks.length > 0 || selection || levels.length > 0) && (
        <Typography variant="caption" color="text.secondary" component="div" className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          <Swatch className="bg-primary" label="Marked" />
          <Swatch className="bg-warning/10 border border-dashed border-warning" label="Queued" />
          <Swatch className="bg-info" label="Being made" />
          <Swatch className="bg-success" label="Ready" />
          <Swatch className="bg-destructive" label="Failed" />
          {levels.length > 0 && <Swatch className="bg-warning" label="Loud" />}
        </Typography>
      )}
    </Box>
  );
}
