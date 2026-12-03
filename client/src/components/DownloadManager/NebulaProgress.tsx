import React, { useEffect, useRef } from 'react';
import './NebulaProgress.css';

export type NebulaProgressVariant = 'busy' | 'filling' | 'finishing' | 'done';

interface NebulaProgressProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  /** busy: working with nothing to measure; filling: value is a percentage;
   *  finishing: the download is in and the file is being put together; done: finished. */
  variant: NebulaProgressVariant;
  /** Filling the second stream of a video whose first stream is already in. */
  secondPart?: boolean;
  value?: number;
  /** The slim 6px bar instead of the 32px bar that carries text. */
  thin?: boolean;
  className?: string;
  children?: React.ReactNode;
}

// The Download Manager's progress bar: drifting stars while busy, a nebula with
// faint warp streaks while filling, a black hole pulling everything in while
// finishing, and a blast that turns it green when done.
const NebulaProgress: React.FC<NebulaProgressProps> = ({ variant, value = 0, secondPart = false, thin = false, className = '', style, children, ...rest }) => {
  const full = variant === 'finishing' || variant === 'done';
  const percent = full ? 100 : Math.max(0, Math.min(100, value));
  const measured = variant === 'filling' || variant === 'done';
  // A new video or stream starts lower than the last value: jump back instead of sliding back.
  const last = useRef(percent);
  useEffect(() => { last.current = percent; }, [percent]);
  const rewind = percent < last.current;
  return (
    <div
      role="progressbar"
      {...rest}
      aria-valuemin={measured ? 0 : undefined}
      aria-valuemax={measured ? 100 : undefined}
      aria-valuenow={measured ? Math.round(percent) : undefined}
      data-variant={variant}
      className={`nebula-bar nebula-${variant}${secondPart ? ' nebula-part2' : ''}${rewind ? ' nebula-rewind' : ''}${thin ? ' nebula-thin' : ''} ${className}`.trim()}
      style={{ ...style, '--p': `${percent}%` } as React.CSSProperties}
    >
      <div className="nebula-clip">
        <div className="nebula-space" />
        <div className="nebula-motes" />
        {secondPart && <div className="nebula-part1" />}
        <div className="nebula-fill">
          <div className="nebula-cloud" />
          <div className="nebula-cloud-done" />
          <div className="nebula-motes" />
          <div className="nebula-streaks" />
          {full && (
            <>
              <div className="nebula-infall-out" />
              <div className="nebula-infall-in" />
              <div className="nebula-dark" />
              <div className="nebula-disk" />
              <div className="nebula-flash" />
              <div className="nebula-embers" />
              <div className="nebula-flare" />
            </>
          )}
        </div>
        <div className="nebula-front" />
      </div>
      {children && <div className="nebula-label">{children}</div>}
    </div>
  );
};

export default NebulaProgress;
