import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import React, { useRef } from 'react';
import { MemoryRouter } from 'react-router-dom';
import DownloadProgress from '../DownloadProgress';
import WebSocketContext from '../../../contexts/WebSocketContext';
import { Job } from '../../../types/Job';

const pendingJobs: Job[] = [
  {
    id: 'job-1',
    jobType: 'Channel Downloads',
    status: 'Pending',
    output: 'Queued',
    timeCreated: Date.now() - 1000 * 60 * 2,
    timeInitiated: Date.now() - 1000 * 60 * 2,
    data: { videos: [] },
  },
];

const meta: Meta<typeof DownloadProgress> = {
  title: 'Components/DownloadManager/DownloadProgress',
  component: DownloadProgress,
  decorators: [
    (Story) => (
      <MemoryRouter>
        <WebSocketContext.Provider
          value={{
            socket: null,
            subscribe: () => {},
            unsubscribe: () => {},
          }}
        >
          <Story />
        </WebSocketContext.Provider>
      </MemoryRouter>
    ),
  ],
  render: (args) => {
    const downloadProgressRef = useRef({ index: null, message: '' });
    const downloadInitiatedRef = useRef(false);
    return (
      <DownloadProgress
        {...args}
        downloadProgressRef={downloadProgressRef}
        downloadInitiatedRef={downloadInitiatedRef}
      />
    );
  },
  args: {
    jobs: pendingJobs,
    token: 'storybook-token',
  },
};

export default meta;
type Story = StoryObj<typeof DownloadProgress>;

export const ShowsQueuedJobs: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await expect(canvas.getByText('Download Progress')).toBeInTheDocument();
    await expect(canvas.getByTestId('download-queue')).toHaveTextContent('1 job');
  },
};

// Sends one downloadProgress broadcast to the component once it subscribes.
const withBroadcast = (payload: object, jobs: Job[] = []) => ({
  args: { jobs },
  decorators: [
    (Story: React.ComponentType) => (
      <WebSocketContext.Provider
        value={{
          socket: null,
          subscribe: (filter: (message: unknown) => boolean, callback: (data: unknown) => void) => {
            if (filter({ destination: 'broadcast', type: 'downloadProgress' })) {
              setTimeout(() => callback(payload), 0);
            }
          },
          unsubscribe: () => {},
        }}
      >
        <Story />
      </WebSocketContext.Provider>
    ),
  ],
});

// Sends a run of downloadProgress broadcasts, each after its delay in ms.
const withBroadcasts = (steps: [number, object][], jobs: Job[] = []) => ({
  args: { jobs },
  decorators: [
    (Story: React.ComponentType) => (
      <WebSocketContext.Provider
        value={{
          socket: null,
          subscribe: (filter: (message: unknown) => boolean, callback: (data: unknown) => void) => {
            if (filter({ destination: 'broadcast', type: 'downloadProgress' })) {
              steps.forEach(([ms, payload]) => setTimeout(() => callback(payload), ms));
            }
          },
          unsubscribe: () => {},
        }}
      >
        <Story />
      </WebSocketContext.Provider>
    ),
  ],
});

const lookupProgress = (state: string, extra: object) => ({
  progress: {
    jobId: 'job-2',
    progress: { percent: 0, downloadedBytes: 0, totalBytes: 0, speedBytesPerSecond: 0, etaSeconds: 0 },
    stalled: false,
    state,
    downloadType: 'Channel Downloads',
    ...extra,
  },
});

export const ReadingChannelList: Story = withBroadcast(
  lookupProgress('listing', { currentChannelName: 'Bongino', listingPage: 37 }),
);
ReadingChannelList.play = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await expect(await canvas.findByText('Checking Bongino for new videos')).toBeInTheDocument();
};

export const LookingUpVideo: Story = withBroadcast(
  lookupProgress('preparing', {
    currentChannelName: 'twitch',
    videoCount: { current: 3, total: 5, completed: 1, skipped: 2, skippedThisChannel: 2 },
  }),
  pendingJobs,
);
LookingUpVideo.play = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await expect(await canvas.findByText('Looking up video 3 of 5')).toBeInTheDocument();
};

// Inside a job: the hole finishes one video, then the next video's lookup arrives. The finished
// video bursts on its card first, then the lookup card takes over.
const step = (state: string, youtubeId: string, percent = 0) => ({
  progress: {
    jobId: 'job-2',
    youtubeId,
    videoInfo: { displayTitle: youtubeId === 'abcdefghijk' ? 'First video' : '' },
    progress: { percent, downloadedBytes: 0, totalBytes: 0, speedBytesPerSecond: 0, etaSeconds: 30 },
    stalled: false,
    state,
    downloadType: 'Manually Added Urls',
    videoCount: { current: 1, total: 2, completed: 0, skipped: 0, skippedThisChannel: 0 },
  },
});
export const FinishingIntoNextVideo: Story = withBroadcasts([
  [0, step('downloading_video', 'abcdefghijk', 30)],
  [1500, step('downloading_video', 'abcdefghijk', 90)],
  [3000, step('metadata', 'abcdefghijk')],
  [12000, step('preparing', 'bcdefghijkl')],
], pendingJobs);
FinishingIntoNextVideo.play = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await expect(await canvas.findByText('Downloading video stream...')).toBeInTheDocument();
};

// The run from the owner's recording, faster than the bar can animate: a skipped video whose
// subtitle step must not flash a card, a video that downloads and finishes in about two seconds,
// the next lookup, and the run's close. Cards fade and the space resizes instead of popping.
const fast = (state: string, n: number, percent = 0, extra: object = {}) => ({
  progress: {
    jobId: 'job-2',
    youtubeId: `video${String(n).padStart(6, '0')}`,
    videoInfo: { displayTitle: n === 3 ? '' : `Video number ${n}` },
    progress: { percent, downloadedBytes: percent * 224000, totalBytes: 22400000, speedBytesPerSecond: 16300000, etaSeconds: 2 },
    stalled: false,
    state,
    downloadType: 'Full channel download',
    currentChannelName: 'Channel One',
    videoCount: { current: n, total: 184, completed: n - 1, skipped: 0, skippedThisChannel: 0 },
    ...extra,
  },
});
export const FastPhasesFromRecording: Story = withBroadcasts([
  [0, fast('preparing', 3)],
  [1500, fast('preparing_subtitles', 3)],
  [1800, fast('preparing', 4)],
  [2600, fast('preparing_subtitles', 4)],
  [2900, fast('downloading_subtitles', 4, 100)],
  [3300, fast('processing_metadata', 4)],
  [3700, fast('downloading_video', 4, 15)],
  [4200, fast('downloading_video', 4, 70)],
  [4600, fast('downloading_video', 4, 100)],
  [4800, fast('merging', 4)],
  [5200, fast('metadata', 4)],
  [5500, fast('preparing', 5)],
  [9000, fast('downloading_video', 5, 40)],
  [9500, fast('downloading_video', 5, 100)],
  [9700, fast('metadata', 5)],
  [10000, { progress: { stalled: false, state: 'complete' } }],
], pendingJobs);
