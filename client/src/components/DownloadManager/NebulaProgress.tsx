import React from 'react';
import './NebulaProgress.css';

export type NebulaProgressVariant = 'busy' | 'filling' | 'done';

interface NebulaProgressProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'children'> {
  /** busy: working with nothing to measure; filling: value is a percentage; done: finished. */
  variant: NebulaProgressVariant;
  value?: number;
  /** The slim 6px bar instead of the 32px bar that carries text. */
  thin?: boolean;
  className?: string;
  children?: React.ReactNode;
}

// The Download Manager's progress bar: drifting stars while busy, a nebula with
// faint warp streaks while filling, and a gentle turn to green when done.
const NebulaProgress: React.FC<NebulaProgressProps> = ({ variant, value = 0, thin = false, className = '', style, children, ...rest }) => {
  const percent = variant === 'done' ? 100 : Math.max(0, Math.min(100, value));
  const measured = variant !== 'busy';
  return (
    <div
      role="progressbar"
      {...rest}
      aria-valuemin={measured ? 0 : undefined}
      aria-valuemax={measured ? 100 : undefined}
      aria-valuenow={measured ? Math.round(percent) : undefined}
      data-variant={variant}
      className={`nebula-bar nebula-${variant}${thin ? ' nebula-thin' : ''} ${className}`.trim()}
      style={{ ...style, '--p': `${percent}%` } as React.CSSProperties}
    >
      <div className="nebula-clip">
        <div className="nebula-space" />
        <div className="nebula-motes" />
        <div className="nebula-fill">
          <div className="nebula-cloud" />
          <div className="nebula-cloud-done" />
          <div className="nebula-motes" />
          <div className="nebula-streaks" />
          <div className="nebula-flare" />
        </div>
        <div className="nebula-front" />
      </div>
      {children && <div className="nebula-label">{children}</div>}
    </div>
  );
};

export default NebulaProgress;
