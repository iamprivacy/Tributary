import React from 'react';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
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
    localStorage.clear();
    hlsInstances.length = 0;
    HTMLMediaElement.prototype.load = jest.fn();
    HTMLMediaElement.prototype.play = jest.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = jest.fn();
  });

  test('inside another page it edits the video it is given, not the one in the address', async () => {
    answer({ ...fileSource });
    render(
      <MemoryRouter initialEntries={['/clip/4']}>
        <Routes>
          <Route path="/clip/:videoId" element={<ClipEditor token="tok" videoId={9} />} />
        </Routes>
      </MemoryRouter>
    );
    await screen.findByTestId('clip-video');
    expect(mockGet).toHaveBeenCalledWith('/api/videos/9/clip-source', expect.anything());
    expect(mockGet).not.toHaveBeenCalledWith('/api/videos/4/clip-source', expect.anything());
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
    await userEvent.click(screen.getByRole('button', { name: 'Add to queue' }));
    expect(mockPost).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('clip-queue')).getByText('Queue (1)')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Cut queue' }));
    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/api/videos/4/clips', { start: 10, end: 20, title: undefined, exact: false }, { headers: { 'x-access-token': 'tok' } })
    );
    expect(await screen.findByText(/Making 1 clip\./)).toBeInTheDocument();
    expect(screen.queryByTestId('clip-queue')).toBeNull();
  });

  test('queued clips can be changed before they are cut, survive a reload, and a failed one stays queued', async () => {
    answer(fileSource);
    mockPost
      .mockResolvedValueOnce({ data: madeClip })
      .mockRejectedValueOnce({ response: { data: { error: 'The out point is past the end' } } });
    const { unmount } = renderEditor();
    const player = await waitFor(() => screen.getByTestId('clip-video') as HTMLVideoElement);

    await mark(player, 10, 'Set in');
    await mark(player, 20, 'Set out');
    await userEvent.click(screen.getByRole('button', { name: 'Add to queue' }));
    await mark(player, 30, 'Set in');
    await mark(player, 40, 'Set out');
    await userEvent.type(screen.getByLabelText('Clip title'), 'Second');
    await userEvent.click(screen.getByRole('button', { name: 'Add to queue' }));

    // A reload keeps the queue
    unmount();
    renderEditor();
    const queue = await screen.findByTestId('clip-queue');
    expect(within(queue).getByText('Queue (2)')).toBeInTheDocument();

    // Change the first one: its in moves to 12
    await userEvent.click(within(queue).getAllByRole('button', { name: 'Edit' })[0]);
    const again = screen.getByTestId('clip-video') as HTMLVideoElement;
    await mark(again, 12, 'Set in');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(within(screen.getByTestId('clip-queue')).getByText('Queue (2)')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Cut queue' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    expect(mockPost.mock.calls[0][1]).toEqual({ start: 12, end: 20, title: undefined, exact: false });
    expect(mockPost.mock.calls[1][1]).toEqual({ start: 30, end: 40, title: 'Second', exact: false });
    expect(await screen.findByText(/1 of 2 clips sent/)).toBeInTheDocument();
    const left = screen.getByTestId('clip-queue');
    expect(within(left).getByText('Queue (1)')).toBeInTheDocument();
    expect(within(left).getByText('Could not make the clip')).toBeInTheDocument();
  });

  test('the timeline shows the playhead time and a block per queued and made clip', async () => {
    mockGet.mockImplementation((url: string) =>
      Promise.resolve({
        data: url === '/api/clips'
          ? { clips: [madeClip, { ...madeClip, id: 10, status: 'ready' }, { ...madeClip, id: 11, status: 'missing' }], total: 3 }
          : fileSource,
      })
    );
    renderEditor();
    const player = await waitFor(() => screen.getByTestId('clip-video') as HTMLVideoElement);
    await screen.findByTestId('timeline-block-ready');
    expect(screen.getByTestId('timeline-block-making')).toBeInTheDocument();
    expect(screen.queryByTestId('timeline-block-queued')).toBeNull();

    await mark(player, 30, 'Set in');
    expect(screen.getByTestId('timeline-time')).toHaveTextContent('0:30.0');
    await mark(player, 40, 'Set out');
    await userEvent.click(screen.getByRole('button', { name: 'Add to queue' }));
    expect(screen.getByTestId('timeline-block-queued')).toBeInTheDocument();
  });

  test('with Cut as I add on, adding cuts the clip at once', async () => {
    answer(fileSource);
    mockPost.mockResolvedValue({ data: madeClip });
    renderEditor();
    const player = await waitFor(() => screen.getByTestId('clip-video') as HTMLVideoElement);
    await userEvent.click(screen.getByRole('checkbox', { name: 'Cut as I add' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Exact cut' }));
    await mark(player, 10, 'Set in');
    await mark(player, 20, 'Set out');
    await userEvent.click(screen.getByRole('button', { name: 'Cut clip' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/videos/4/clips', expect.objectContaining({ start: 10, end: 20, exact: true }), expect.anything()));
    expect(await screen.findByText(/Making the clip\. An exact cut is encoded/)).toBeInTheDocument();
    expect(screen.queryByTestId('clip-queue')).toBeNull();
  });

  test('with Cut as I add on, changing a queued clip puts it back in the queue instead of cutting it', async () => {
    answer(fileSource);
    renderEditor();
    const player = await screen.findByTestId('clip-video') as HTMLVideoElement;
    await mark(player, 10, 'Set in');
    await mark(player, 20, 'Set out');
    await userEvent.click(screen.getByRole('button', { name: 'Add to queue' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Cut as I add' }));
    await userEvent.click(within(screen.getByTestId('clip-queue')).getByRole('button', { name: 'Edit' }));
    await mark(player, 12, 'Set in');
    await userEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(mockPost).not.toHaveBeenCalled();
    const queue = screen.getByTestId('clip-queue');
    expect(within(queue).getByText('Queue (1)')).toBeInTheDocument();
    expect(within(queue).getByText(/0:12\.0/)).toBeInTheDocument();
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
