import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import DownloadQueue from '../DownloadQueue';
import { QueueVideo } from '../types';

const video = (id: string, state: QueueVideo['state']): QueueVideo => ({
  id, url: null, state, title: `Video ${id}`, channelId: 'UC1', channelName: 'Channel One',
  platform: 'youtube', thumbnail: null, duration: 60,
});

describe('DownloadQueue', () => {
  test('counts the links before the listed ones as finished', () => {
    const queue = {
      jobs: [{
        jobId: 'all', jobType: 'Manually Added Urls', status: 'In Progress' as const, total: 1000, offset: 345, channels: [],
        videos: [video('v1', 'done'), video('v2', 'downloading'), video('v3', 'queued')],
      }],
    };
    render(<DownloadQueue queue={queue} jobCount={1} percent={null} />);

    expect(screen.getByTestId('download-queue')).toHaveTextContent('1 job · downloading 1 · 653 waiting · 346 done');
    expect(screen.getByTestId('queue-job')).toHaveTextContent('346 of 1000 done');
    expect(screen.getByText('+652 more videos in this job')).toBeInTheDocument();
  });
});
