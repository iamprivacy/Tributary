import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios from 'axios';
import ClipEditor from '../ClipEditor';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn(), isAxiosError: () => false }));

const hlsInstances: any[] = [];
jest.mock('hls.js', () => {
  class FakeHls {
    static isSupported = jest.fn(() => true);
    static Events = { LEVEL_UPDATED: 'levelUpdated', ERROR: 'error' };
    config: any;
    loadSource = jest.fn();
    attachMedia = jest.fn();
    on = jest.fn();
    destroy = jest.fn();
    constructor(config: any) {
      this.config = config;
      hlsInstances.push(this);
    }
  }
  return { __esModule: true, default: FakeHls };
});

const mockGet = axios.get as jest.Mock;
const mockPost = axios.post as jest.Mock;

const video = {
  id: 4, youtubeId: 'abc123', title: 'Evening show', channelId: 'rumble-abc', channelName: 'Some Channel',
  platform: 'rumble', url: null, liveState: null, duration: 60,
};
const fileSource = { video, mode: 'file', seconds: 60, recording: false, audioOnly: false, src: '/api/videos/abc123/stream', livePreview: true };
const liveSource = {
  video: { ...video, liveState: 'recording' }, mode: 'live', seconds: 30, recording: true, audioOnly: false,
  src: '/api/live/4/preview/index.m3u8', livePreview: true,
};
const madeClip = {
  id: 9, channelId: 'rumble-abc', channelName: 'Some Channel', videoId: 4, videoTitle: 'Evening show', title: 'Clip',
  startSeconds: 10, endSeconds: 20, duration: null, exact: false, status: 'making', filePath: null, fileSize: null,
  errorMessage: null, createdAt: '2026-12-01T10:00:00.000Z', finishedAt: null,
};

const answer = (source: any) =>
  mockGet.mockImplementation((url: string) =>
    Promise.resolve({ data: url === '/api/clips' ? { clips: [], total: 0 } : source })
  );

const renderEditor = () =>
  render(
    <MemoryRouter initialEntries={['/clip/4']}>
      <Routes>
        <Route path="/clip/:videoId" element={<ClipEditor token="tok" />} />
      </Routes>
    </MemoryRouter>
  );

const mark = (video: HTMLVideoElement, seconds: number, button: string) => {
  Object.defineProperty(video, 'currentTime', { configurable: true, writable: true, value: seconds });
  fireEvent.timeUpdate(video);
  return userEvent.click(screen.getByRole('button', { name: button }));
};

describe('ClipEditor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hlsInstances.length = 0;
    HTMLMediaElement.prototype.load = jest.fn();
    HTMLMediaElement.prototype.play = jest.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = jest.fn();
  });

  test('file mode plays the file with the token, marks in and out, and posts the clip', async () => {
    answer(fileSource);
    mockPost.mockResolvedValue({ data: madeClip });
    renderEditor();
    const player = await waitFor(() => {
      const el = screen.getByTestId('clip-video') as HTMLVideoElement;
      expect(el).toHaveAttribute('src', '/api/videos/abc123/stream?token=tok');
      return el;
    });
    expect(mockGet).toHaveBeenCalledWith('/api/videos/4/clip-source', { headers: { 'x-access-token': 'tok' } });
    expect(screen.getByRole('link', { name: 'Some Channel' })).toHaveAttribute('href', '/channel/rumble-abc');

    await mark(player, 10, 'Set in');
    await mark(player, 20, 'Set out');
    await userEvent.click(screen.getByRole('button', { name: 'Create clip' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/videos/4/clips', { start: 10, end: 20, title: undefined, exact: false }, { headers: { 'x-access-token': 'tok' } })
    );
    expect(await screen.findByText(/Making the clip\. It is ready in a few seconds/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Exact cut' }));
    await userEvent.click(screen.getByRole('button', { name: 'Create clip' }));
    await waitFor(() => expect(mockPost).toHaveBeenLastCalledWith('/api/videos/4/clips', expect.objectContaining({ exact: true }), expect.anything()));
    expect(await screen.findByText(/Making the clip\. An exact cut is encoded/)).toBeInTheDocument();
  });

  test('live mode builds Hls with an xhrSetup that sends the token and loads the preview', async () => {
    answer(liveSource);
    renderEditor();
    await waitFor(() => expect(hlsInstances).toHaveLength(1));
    const hls = hlsInstances[0];
    expect(hls.loadSource).toHaveBeenCalledWith('/api/live/4/preview/index.m3u8');
    expect(hls.attachMedia).toHaveBeenCalled();
    const xhr = { setRequestHeader: jest.fn() };
    hls.config.xhrSetup(xhr);
    expect(xhr.setRequestHeader).toHaveBeenCalledWith('x-access-token', 'tok');
    expect(screen.getByText('Recording')).toBeInTheDocument();
  });

  test('a stream with no preview yet says so instead of showing a player', async () => {
    answer({ ...liveSource, mode: null, src: null, seconds: null });
    renderEditor();
    expect(await screen.findByText(/only just started recording/)).toBeInTheDocument();
    expect(screen.queryByTestId('clip-video')).toBeNull();
  });

  test('a failed source load shows the error', async () => {
    mockGet.mockRejectedValue(new Error('x'));
    renderEditor();
    expect(await screen.findByText('Could not load this video')).toBeInTheDocument();
  });
});
