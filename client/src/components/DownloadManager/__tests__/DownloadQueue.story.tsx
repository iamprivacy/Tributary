import type { Meta, StoryObj } from '@storybook/react';
import { expect, within } from 'storybook/test';
import React, { useRef } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { http, HttpResponse } from 'msw';
import DownloadProgress from '../DownloadProgress';
import WebSocketContext from '../../../contexts/WebSocketContext';
import { Job } from '../../../types/Job';
import { QueueJob, QueueVideo } from '../types';

// Stand-in thumbnails drawn here, so the stories need no network.
const art = (seed: number) => {
  const h = Math.round(seed * 137.508) % 360;
  const h2 = (h + 50) % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">`
    + `<stop offset="0" stop-color="hsl(${h} 60% 34%)"/><stop offset="1" stop-color="hsl(${h2} 55% 18%)"/></linearGradient>`
    + `<radialGradient id="s"><stop offset="0" stop-color="hsl(${h2} 85% 72%)"/><stop offset="1" stop-color="hsl(${h2} 85% 72%)" stop-opacity="0"/></radialGradient></defs>`
    + `<rect width="320" height="180" fill="url(#g)"/><circle cx="${60 + (seed * 37) % 200}" cy="70" r="46" fill="url(#s)"/>`
    + `<rect y="110" width="320" height="70" fill="hsl(${h} 40% 12%)" opacity=".8"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
};

const TITLES = ['Restoring a 1950s hand plane, start to finish', 'Why the station wobbles in a solar storm',
  'Forging a damascus billet in one afternoon', 'Three hours of quiet night radio', 'Morning market walk',
  'Building the harbor in one stream', 'Twelve-hour hill climb, live', 'The week in review'];
let seed = 0;
const video = (channelId: string, channelName: string, state: QueueVideo['state'], extra: Partial<QueueVideo> = {}): QueueVideo => {
  seed += 1;
  return {
    id: `vid${String(seed).padStart(8, '0')}`, url: null, state, title: TITLES[seed % TITLES.length],
    channelId, channelName, platform: 'youtube', thumbnail: art(seed), duration: 240 + seed * 97, ...extra,
  };
};
const job = (jobId: string, jobType: string, status: QueueJob['status'], videos: QueueVideo[], extra: Partial<QueueJob> = {}): QueueJob => ({
  jobId, jobType, status, total: videos.length, channels: [], videos, ...extra,
});

const pageJob = (id: string, status: string, jobType: string): Job => ({
  id, jobType, status, output: '', timeCreated: Date.now(), timeInitiated: Date.now(), data: { videos: [] },
});

const downloading = (jobId: string, title: string, percent: number, extra: object = {}) => ({
  progress: {
    jobId,
    progress: { percent, downloadedBytes: 61e6, totalBytes: 132.6e6, speedBytesPerSecond: 4.2e6, etaSeconds: 72 },
    stalled: false,
    state: 'downloading_video',
    downloadType: 'Manually Added Urls',
    videoInfo: { channel: 'Tidewater Workshop', title, displayTitle: title },
    videoCount: { current: 3, total: 8, completed: 2, skipped: 0, skippedThisChannel: 0 },
    ...extra,
  },
});

function story(queueJobs: QueueJob[], pageJobs: Job[], payload: object | null): StoryObj<typeof DownloadProgress> {
  return {
    args: { jobs: pageJobs, token: 'storybook-token' },
    parameters: { msw: { handlers: [http.get('/api/jobs/queue', () => HttpResponse.json({ jobs: queueJobs }))] } },
    decorators: [
      (Story: React.ComponentType) => (
        <WebSocketContext.Provider
          value={{
            socket: null,
            subscribe: (filter: (message: unknown) => boolean, callback: (data: unknown) => void) => {
              if (payload && filter({ destination: 'broadcast', type: 'downloadProgress' })) {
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
  };
}

const meta: Meta<typeof DownloadProgress> = {
  title: 'Components/DownloadManager/DownloadQueue',
  component: DownloadProgress,
  parameters: { layout: 'padded' },
  decorators: [(Story) => <MemoryRouter><div style={{ maxWidth: 980, margin: '0 auto' }}><Story /></div></MemoryRouter>],
  render: (args) => {
    const downloadProgressRef = useRef({ index: null, message: '' });
    const downloadInitiatedRef = useRef(false);
    return <DownloadProgress {...args} downloadProgressRef={downloadProgressRef} downloadInitiatedRef={downloadInitiatedRef} />;
  },
};
export default meta;
type Story = StoryObj<typeof DownloadProgress>;

seed = 0;
const nowVideo = video('UC1', 'Tidewater Workshop', 'downloading');
const manualRun = job('run', 'Manually Added Urls', 'In Progress', [
  video('UC1', 'Tidewater Workshop', 'done'), video('UC1', 'Tidewater Workshop', 'done'), nowVideo,
  video('UC1', 'Tidewater Workshop', 'queued'), video('UC2', 'Low Orbit Notes', 'queued'),
  video('UC2', 'Low Orbit Notes', 'queued'), video('UC2', 'Low Orbit Notes', 'skipped'), video('UC3', 'Ember & Anvil', 'queued'),
]);
const channelCheck = job('check', 'Channel Downloads - 1 group(s)', 'Pending', [], {
  channels: ['Moss Valley', 'Brass Tacks Garage', 'Cedar Lane Cooking', 'Low Orbit Notes', 'Ember & Anvil']
    .map((name, i) => ({ channelId: `UCc${i}`, name, platform: 'youtube', state: 'waiting' as const })),
});
const downloadAll = job('all', 'Channel Download All: Night Shift Radio', 'Pending',
  Array.from({ length: 40 }, () => video('UC9', 'Night Shift Radio', 'queued')), { total: 240 });

export const RunningWithQueue: Story = story(
  [manualRun, channelCheck, downloadAll],
  [pageJob('run', 'In Progress', 'Manually Added Urls'), pageJob('check', 'Pending', 'Channel Downloads'), pageJob('all', 'Pending', 'Manually Added Urls')],
  downloading('run', nowVideo.title as string, 46),
);
RunningWithQueue.play = async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await expect(await canvas.findByText('Low Orbit Notes')).toBeInTheDocument();
  await expect(canvas.getByTestId('downloading-now')).toHaveTextContent('video 3 of 8');
  await expect(canvas.getByText('+200 more videos in this job')).toBeInTheDocument();
};

seed = 40;
const checkNow = video('UCc2', 'Cedar Lane Cooking', 'downloading');
export const ChannelCheckRunning: Story = story(
  [job('check', 'Channel Downloads - 1 group(s)', 'In Progress',
    [video('UCc0', 'Moss Valley', 'done'), video('UCc1', 'Brass Tacks Garage', 'done'), checkNow], {
      channels: channelCheck.channels.map((channel, i) => ({ ...channel, state: i < 2 ? 'checked' : i === 2 ? 'checking' : 'waiting' })),
    })],
  [pageJob('check', 'In Progress', 'Channel Downloads')],
  downloading('check', checkNow.title as string, 22, { downloadType: 'Channel Downloads', currentChannelName: 'Cedar Lane Cooking' }),
);

seed = 60;
const rumbleNow = video('rumble-1', 'Fieldnotes Daily', 'downloading', { platform: 'rumble' });
export const OtherPlatforms: Story = story(
  [job('mixed', 'Manually Added Urls', 'In Progress', [
    video('rumble-1', 'Fieldnotes Daily', 'done', { platform: 'rumble' }), rumbleNow,
    video('twitch-2', 'pixelharbor', 'queued', { platform: 'twitch' }), video('kick-3', 'GritStream', 'queued', { platform: 'kick' }),
    { id: null, url: 'https://www.bitchute.com/video/k3Rq9xYz', state: 'queued', title: null, channelId: null, channelName: null,
      platform: 'bitchute', thumbnail: null, duration: null },
  ])],
  [pageJob('mixed', 'In Progress', 'Manually Added Urls')],
  downloading('mixed', rumbleNow.title as string, 71),
);

export const QueuedOnly: Story = story(
  [channelCheck, downloadAll],
  [pageJob('check', 'Pending', 'Channel Downloads'), pageJob('all', 'Pending', 'Manually Added Urls')],
  null,
);
