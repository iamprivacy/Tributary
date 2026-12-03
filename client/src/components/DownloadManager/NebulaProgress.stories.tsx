import React, { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react';
import NebulaProgress, { NebulaProgressVariant } from './NebulaProgress';

const meta: Meta<typeof NebulaProgress> = {
  title: 'DownloadManager/NebulaProgress',
  component: NebulaProgress,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <div style={{ background: '#0d1017', padding: 24 }}><Story /></div>],
};

export default meta;
type Story = StoryObj<typeof NebulaProgress>;

export const Busy: Story = { args: { variant: 'busy', children: 'Looking up the video…' } };
export const Filling: Story = { args: { variant: 'filling', value: 58 } };
export const SecondPart: Story = { args: { variant: 'filling', value: 41, secondPart: true } };
export const Finishing: Story = { args: { variant: 'finishing' } };

interface Step { variant: NebulaProgressVariant; secondPart?: boolean; from?: number; to?: number; ms: number; label: string }
const run = (finishMs: number): Step[] => [
  { variant: 'busy', ms: 2500, label: 'Looking up the video' },
  { variant: 'filling', from: 0, to: 100, ms: 4000, label: 'Downloading video stream...' },
  { variant: 'filling', secondPart: true, from: 0, to: 100, ms: 2500, label: 'Downloading audio stream...' },
  { variant: 'finishing', secondPart: true, ms: finishMs, label: 'Adding metadata...' },
  { variant: 'done', secondPart: true, ms: 7000, label: 'Download completed' },
];

// One bar driven through every phase, the way the Download Manager drives it.
const WholeRunDemo: React.FC<{ RUN: Step[] }> = ({ RUN }) => {
  const [run, setRun] = useState(0);
  const [index, setIndex] = useState(0);
  const [value, setValue] = useState(0);
  const step = RUN[index];

  useEffect(() => {
    setIndex(0);
  }, [run]);

  useEffect(() => {
    const started = Date.now();
    if (step.from !== undefined) setValue(step.from);
    const tick = setInterval(() => {
      const t = Math.min(1, (Date.now() - started) / step.ms);
      if (step.from !== undefined && step.to !== undefined) setValue(step.from + (step.to - step.from) * t);
      if (t === 1) {
        clearInterval(tick);
        if (index < RUN.length - 1) setIndex(index + 1);
      }
    }, 120);
    return () => clearInterval(tick);
  }, [index, run, step]);

  return (
    <div style={{ display: 'grid', gap: 10, color: '#adc6ff', font: '13px system-ui' }}>
      <NebulaProgress variant={step.variant} secondPart={step.secondPart} value={value}>
        <span style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{step.label}</span>
      </NebulaProgress>
      <button type="button" style={{ justifySelf: 'start' }} onClick={() => setRun(run + 1)}>Replay</button>
    </div>
  );
};

export const WholeRun: Story = { render: () => <WholeRunDemo RUN={run(6000)} /> };
// A big file: adding metadata runs long, and the hole only reaches its end when the video is done.
export const WholeRunLongFinish: Story = { render: () => <WholeRunDemo RUN={run(45000)} /> };
