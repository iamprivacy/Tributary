import React from 'react';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import axios from 'axios';
import ClipEditor from '../ClipEditor';
import Hls from 'hls.js';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn(), isAxiosError: () => false }));

const hlsInstances: any[] = [];
jest.mock('hls.js', () => {
  class FakeHls {
    static isSupported = jest.fn(() => true);
    static Events = { LEVEL_UPDATED: 'levelUpdated', ERROR: 'error', MANIFEST_PARSED: 'manifestParsed' };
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

const noSound = { step: 0.2, left: [], right: null, making: false, complete: true };
const answer = (source: any, sound: any = noSound) =>
  mockGet.mockImplementation((url: string) =>
    Promise.resolve({
      data: url === '/api/clips' ? { clips: [], total: 0 } : url.endsWith('/sound-levels') ? sound : source,
    })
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
  return userEvent.click(screen.getByRole('button', { name: new RegExp(`^${button}`) }));
};

describe('ClipEditor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    localStorage.clear();
    hlsInstances.length = 0;
    // resetMocks empties it after each test: a second live test would get no hls.js
    (Hls as any).isSupported.mockReturnValue(true);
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
    await userEvent.click(screen.getByRole('button', { name: 'Exact' }));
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

  describe('the preview quality', () => {
    const withQualities = { ...liveSource, qualities: [1080, 720, 480, 360] };
    const pick = async (name: string) => {
      fireEvent.mouseDown(screen.getByLabelText('Preview quality'));
      fireEvent.click(await screen.findByRole('option', { name }));
    };
    const tall = (player: HTMLVideoElement, height: number) => {
      Object.defineProperty(player, 'videoHeight', { configurable: true, value: height });
      fireEvent(player, new Event('resize'));
    };

    test('a lower quality plays its own playlist from where the player was, and is remembered', async () => {
      answer(withQualities);
      renderEditor();
      await waitFor(() => expect(hlsInstances).toHaveLength(1));
      const player = screen.getByTestId('clip-video') as HTMLVideoElement;
      tall(player, 720);
      // Only what is below the source is offered
      fireEvent.mouseDown(screen.getByLabelText('Preview quality'));
      expect(await screen.findByRole('option', { name: 'Source (720p)' })).toBeInTheDocument();
      expect(screen.queryByRole('option', { name: '1080p' })).not.toBeInTheDocument();
      expect(screen.queryByRole('option', { name: '720p' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('option', { name: '480p' }));

      Object.defineProperty(player, 'currentTime', { configurable: true, writable: true, value: 12 });
      await waitFor(() => expect(hlsInstances).toHaveLength(2));
      expect(hlsInstances[0].destroy).toHaveBeenCalled();
      expect(hlsInstances[1].loadSource).toHaveBeenCalledWith('/api/live/4/preview/q/480/index.m3u8');
      expect(localStorage.getItem('clipPreviewQuality')).toBe('480');

      await pick('Source (720p)');
      await waitFor(() => expect(hlsInstances).toHaveLength(3));
      expect(hlsInstances[2].loadSource).toHaveBeenCalledWith('/api/live/4/preview/index.m3u8');
      expect(localStorage.getItem('clipPreviewQuality')).toBeNull();
    });

    test('the switch starts where the player was', async () => {
      answer(withQualities);
      renderEditor();
      await waitFor(() => expect(hlsInstances).toHaveLength(1));
      const player = screen.getByTestId('clip-video') as HTMLVideoElement;
      Object.defineProperty(player, 'currentTime', { configurable: true, writable: true, value: 12 });
      await pick('360p');
      await waitFor(() => expect(hlsInstances).toHaveLength(2));
      expect(hlsInstances[1].config.startPosition).toBe(12);
    });

    test('a remembered quality the source is not taller than plays the source', async () => {
      localStorage.setItem('clipPreviewQuality', '720');
      answer(withQualities);
      renderEditor();
      await waitFor(() => expect(hlsInstances).toHaveLength(1));
      expect(hlsInstances[0].loadSource).toHaveBeenCalledWith('/api/live/4/preview/q/720/index.m3u8');
      // It came out 480 tall: the source is no taller, so the player goes back to it
      tall(screen.getByTestId('clip-video') as HTMLVideoElement, 480);
      await waitFor(() => expect(hlsInstances).toHaveLength(2));
      expect(hlsInstances[1].loadSource).toHaveBeenCalledWith('/api/live/4/preview/index.m3u8');
      // The choice is kept for a taller stream
      expect(localStorage.getItem('clipPreviewQuality')).toBe('720');
    });

    describe('a source this browser cannot decode', () => {
      const original = (window as any).MediaSource;
      afterEach(() => {
        (window as any).MediaSource = original;
      });
      const refuse = (refused: string) => {
        (window as any).MediaSource = { isTypeSupported: jest.fn((type: string) => !type.includes(refused)) };
      };

      test('plays the top quality made on the server, with no Source in the menu, and shows frames from the lowest', async () => {
        refuse('hvc1');
        answer({ ...withQualities, previewCodecs: ['hevc'] });
        renderEditor();
        await waitFor(() => expect(hlsInstances.length).toBeGreaterThan(0));
        expect(hlsInstances[0].loadSource).toHaveBeenCalledWith('/api/live/4/preview/q/1080/index.m3u8');
        fireEvent.mouseDown(screen.getByLabelText('Preview quality'));
        expect(await screen.findByRole('option', { name: '1080p' })).toBeInTheDocument();
        expect(screen.queryByRole('option', { name: /^Source/ })).not.toBeInTheDocument();
        const sources = hlsInstances.flatMap((hls) => hls.loadSource.mock.calls.map(([src]: [string]) => src));
        expect(sources).not.toContain('/api/live/4/preview/index.m3u8');
      });

      test('a codec the browser can play keeps the source', async () => {
        refuse('av01');
        answer({ ...withQualities, previewCodecs: ['hevc'] });
        renderEditor();
        await waitFor(() => expect(hlsInstances).toHaveLength(1));
        expect(hlsInstances[0].loadSource).toHaveBeenCalledWith('/api/live/4/preview/index.m3u8');
      });

      test('a player that fails on the codec moves to a quality made on the server', async () => {
        answer(withQualities);
        renderEditor();
        await waitFor(() => expect(hlsInstances).toHaveLength(1));
        const onError = hlsInstances[0].on.mock.calls.find(([name]: [string]) => name === 'error')[1];
        act(() => onError('error', { fatal: true, details: 'bufferAddCodecError' }));
        await waitFor(() => expect(hlsInstances).toHaveLength(2));
        expect(hlsInstances[1].loadSource).toHaveBeenCalledWith('/api/live/4/preview/q/1080/index.m3u8');
        expect(screen.queryByText(/could not be played/)).not.toBeInTheDocument();
      });
    });

    test('a saved file has no quality menu', async () => {
      answer({ ...fileSource, qualities: [] });
      renderEditor();
      await screen.findByTestId('clip-video');
      expect(screen.queryByLabelText('Preview quality')).not.toBeInTheDocument();
    });
  });

  describe('the preview over the timeline', () => {
    // jsdom has no PointerEvent: a MouseEvent carrying the pointer's type and id stands in
    const realPointerEvent = window.PointerEvent;
    beforeAll(() => {
      class FakePointerEvent extends MouseEvent {
        pointerType: string;
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerType = init.pointerType ?? 'mouse';
          this.pointerId = init.pointerId ?? 1;
        }
      }
      (window as any).PointerEvent = FakePointerEvent;
    });
    afterAll(() => {
      (window as any).PointerEvent = realPointerEvent;
    });

    // jsdom lays nothing out: the bar is 600 px wide from x = 0
    const layOut = (bar: HTMLElement) => {
      bar.getBoundingClientRect = () =>
        ({ left: 0, right: 600, top: 0, bottom: 44, width: 600, height: 44, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
      Object.defineProperty(bar, 'clientWidth', { configurable: true, value: 600 });
      bar.setPointerCapture = jest.fn();
    };

    test('a mouse over the whole-stream bar shows the time under it and reads its frame from the file', async () => {
      answer(fileSource);
      renderEditor();
      await screen.findByTestId('clip-video');
      const bar = screen.getByRole('slider', { name: 'Whole stream' });
      layOut(bar);
      expect(screen.queryByTestId('scrub-preview-time')).toBeNull();

      fireEvent.pointerMove(bar, { clientX: 150, clientY: 10, pointerType: 'mouse' });
      expect(await screen.findByTestId('scrub-preview-time')).toHaveTextContent('0:15.0');
      const frame = (await screen.findByTestId('scrub-preview-video')) as HTMLVideoElement;
      await waitFor(() => expect(frame).toHaveAttribute('src', '/api/videos/abc123/stream?token=tok'));
      expect(frame.muted).toBe(true);
      // Hovering does not move the playhead
      expect(screen.getByTestId('timeline-time')).toHaveTextContent('0:00.0');

      // Once the file's size is known, the frame player seeks to the time asked for
      Object.defineProperty(frame, 'readyState', { configurable: true, value: 1 });
      fireEvent.loadedMetadata(frame);
      expect(frame.currentTime).toBe(15);
      // Moves during a seek wait for it: the latest one is asked for next
      fireEvent.pointerMove(bar, { clientX: 300, clientY: 10, pointerType: 'mouse' });
      fireEvent.pointerMove(bar, { clientX: 450, clientY: 10, pointerType: 'mouse' });
      expect(frame.currentTime).toBe(15);
      fireEvent.seeked(frame);
      expect(frame.currentTime).toBe(45);
      expect(screen.getByTestId('scrub-preview-time')).toHaveTextContent('0:45.0');

      fireEvent.pointerLeave(bar, { pointerType: 'mouse' });
      expect(screen.queryByTestId('scrub-preview-time')).toBeNull();
      // Out of the page, not only hidden, so no native overlay of the kept frame player stays painted
      expect(screen.getByTestId('scrub-preview')).toHaveStyle({ display: 'none' });
      expect(frame).not.toHaveAttribute('controls');
      // The player is never painted: its frames are drawn on a canvas, so no play button can show over them
      expect(frame).toHaveStyle({ display: 'none' });
      expect(screen.getByTestId('scrub-preview-frame').tagName).toBe('CANVAS');
    });

    test('pressing and dragging on the whole-stream bar jumps there, and a touch\'s preview goes when it lifts', async () => {
      answer(fileSource);
      renderEditor();
      const player = (await screen.findByTestId('clip-video')) as HTMLVideoElement;
      const bar = screen.getByRole('slider', { name: 'Whole stream' });
      layOut(bar);

      fireEvent.pointerDown(bar, { clientX: 300, clientY: 10, pointerType: 'touch', pointerId: 1 });
      expect(player.currentTime).toBe(30);
      expect(screen.getByTestId('scrub-preview-time')).toHaveTextContent('0:30.0');
      fireEvent.pointerMove(bar, { clientX: 360, clientY: 10, pointerType: 'touch', pointerId: 1 });
      expect(player.currentTime).toBe(36);
      expect(screen.getByTestId('timeline-time')).toHaveTextContent('0:36.0');

      fireEvent.pointerUp(bar, { clientX: 360, clientY: 10, pointerType: 'touch', pointerId: 1 });
      expect(screen.queryByTestId('scrub-preview-time')).toBeNull();
    });

    test('the tape keeps the playhead in the middle: dragging it moves the video the other way, and a press goes to the spot', async () => {
      answer(fileSource);
      renderEditor();
      const player = (await screen.findByTestId('clip-video')) as HTMLVideoElement;
      const tape = screen.getByRole('slider', { name: 'Tape' });
      layOut(tape);
      // 6 minutes across 600 px by default: the playhead at 0:00 sits at 300 px

      // Hovering shows the frame and time under the pointer, and a line on the tape
      fireEvent.pointerMove(tape, { clientX: 350, clientY: 10, pointerType: 'mouse' });
      expect(await screen.findByTestId('scrub-preview-time')).toHaveTextContent('0:30.0');
      expect(screen.getByTestId('timeline-hover')).toBeInTheDocument();

      // Dragged 60 px to the left: 36 seconds later
      fireEvent.pointerDown(tape, { clientX: 300, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      fireEvent.pointerMove(tape, { clientX: 240, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      expect(player.currentTime).toBe(36);
      expect(screen.queryByTestId('scrub-preview-time')).toBeNull();
      fireEvent.pointerUp(tape, { clientX: 240, clientY: 10, pointerType: 'mouse', pointerId: 1 });

      // Now 0:36 is in the middle: a press without a drag at 330 px is 18 seconds later
      fireEvent.pointerDown(tape, { clientX: 330, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      fireEvent.pointerUp(tape, { clientX: 330, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      expect(player.currentTime).toBeCloseTo(54);
    });

    test('on the tape, Shift-dragging marks a range and the tabs drag the in and out', async () => {
      answer(fileSource);
      renderEditor();
      await screen.findByTestId('clip-video');
      const tape = screen.getByRole('slider', { name: 'Tape' });
      layOut(tape);

      fireEvent.pointerDown(tape, { clientX: 310, clientY: 10, pointerType: 'mouse', pointerId: 1, shiftKey: true });
      fireEvent.pointerMove(tape, { clientX: 340, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      fireEvent.pointerUp(tape, { clientX: 340, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      expect(screen.getByRole('button', { name: 'Go to the in point' })).toHaveTextContent('0:06.0');
      expect(screen.getByRole('button', { name: 'Go to the out point' })).toHaveTextContent('0:24.0');
      expect(screen.getByTestId('timeline-selection')).toBeInTheDocument();

      // The out tab sits at 340 px: grab it and drag it to 350 px
      fireEvent.pointerDown(tape, { clientX: 342, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      fireEvent.pointerMove(tape, { clientX: 350, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      fireEvent.pointerUp(tape, { clientX: 350, clientY: 10, pointerType: 'mouse', pointerId: 1 });
      expect(screen.getByRole('button', { name: 'Go to the out point' })).toHaveTextContent('0:30.0');
      expect(screen.getByRole('button', { name: 'Go to the in point' })).toHaveTextContent('0:06.0');
    });

    test('the tape\'s width is picked with its buttons and remembered', async () => {
      answer(fileSource);
      renderEditor();
      await screen.findByTestId('clip-video');
      expect(screen.getByRole('button', { name: '6 min' })).toHaveAttribute('aria-pressed', 'true');
      await userEvent.click(screen.getByRole('button', { name: '1 min' }));
      expect(screen.getByRole('button', { name: '1 min' })).toHaveAttribute('aria-pressed', 'true');
      expect(localStorage.getItem('clipTapeSpan')).toBe('60');
      const tape = screen.getByRole('slider', { name: 'Tape' });
      layOut(tape);
      // 1 minute across 600 px: 100 px is 10 seconds
      fireEvent.pointerMove(tape, { clientX: 400, clientY: 10, pointerType: 'mouse' });
      expect(await screen.findByTestId('scrub-preview-time')).toHaveTextContent('0:10.0');
    });

    test('a recording\'s preview frames come from a second hls.js player of the same playlist, made on the first hover', async () => {
      answer(liveSource);
      renderEditor();
      await waitFor(() => expect(hlsInstances).toHaveLength(1));
      const bar = screen.getByRole('slider', { name: 'Whole stream' });
      layOut(bar);
      // The length comes from the playlist
      const onLevel = hlsInstances[0].on.mock.calls.find(([name]: [string]) => name === 'levelUpdated')[1];
      act(() => onLevel('levelUpdated', { details: { fragments: [{ start: 0, duration: 30 }] } }));

      fireEvent.pointerMove(bar, { clientX: 200, clientY: 10, pointerType: 'mouse' });
      expect(await screen.findByTestId('scrub-preview-time')).toHaveTextContent('0:10.0');
      await waitFor(() => expect(hlsInstances).toHaveLength(2));
      const frames = hlsInstances[1];
      expect(frames.loadSource).toHaveBeenCalledWith('/api/live/4/preview/index.m3u8');
      expect(frames.attachMedia).toHaveBeenCalledWith(screen.getByTestId('scrub-preview-video'));
      expect(frames.config.startPosition).toBe(10);
      const xhr = { setRequestHeader: jest.fn() };
      frames.config.xhrSetup(xhr);
      expect(xhr.setRequestHeader).toHaveBeenCalledWith('x-access-token', 'tok');
      // The part not recorded yet is shown as such on the tape
      expect(screen.getByText('Not recorded yet')).toBeInTheDocument();
    });

    test('an audio download shows only the time, with no frame player', async () => {
      answer({ ...fileSource, audioOnly: true });
      renderEditor();
      await screen.findByTestId('clip-video');
      const bar = screen.getByRole('slider', { name: 'Whole stream' });
      layOut(bar);
      fireEvent.pointerMove(bar, { clientX: 60, clientY: 10, pointerType: 'mouse' });
      expect(await screen.findByTestId('scrub-preview-time')).toHaveTextContent('0:06.0');
      expect(screen.queryByTestId('scrub-preview-video')).toBeNull();
      expect(screen.getByText('Audio only')).toBeInTheDocument();
    });
  });

  describe('a stream\'s sound', () => {
    const parsed = () => {
      const handlers = hlsInstances[0].on.mock.calls.filter(([name]: [string]) => name === 'manifestParsed');
      act(() => handlers.forEach(([, handler]: [string, () => void]) => handler()));
    };

    test('a watch starts playing with its sound on at half volume', async () => {
      answer({ ...liveSource, watching: true });
      renderEditor();
      await waitFor(() => expect(hlsInstances).toHaveLength(1));
      const player = screen.getByTestId('clip-video') as HTMLVideoElement;
      parsed();
      await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
      expect(player.muted).toBe(false);
      expect(player.volume).toBe(0.5);
      expect(screen.queryByRole('button', { name: 'Turn sound on' })).toBeNull();
    });

    test('a browser that only allows it muted plays it muted, and the sound comes on at the first click', async () => {
      (HTMLMediaElement.prototype.play as jest.Mock)
        .mockImplementationOnce(() => Promise.reject(new Error('NotAllowedError')))
        .mockImplementation(() => Promise.resolve());
      answer({ ...liveSource, watching: true });
      renderEditor();
      await waitFor(() => expect(hlsInstances).toHaveLength(1));
      const player = screen.getByTestId('clip-video') as HTMLVideoElement;
      parsed();
      const button = await screen.findByRole('button', { name: 'Turn sound on' });
      expect(player.muted).toBe(true);
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
      await userEvent.click(button);
      expect(player.muted).toBe(false);
      expect(player.volume).toBe(0.5);
      expect(screen.queryByRole('button', { name: 'Turn sound on' })).toBeNull();
    });
  });

  describe('sound', () => {
    test('the tape shows the sound as a ribbon: the left channel above the line, the right below', async () => {
      // Loud on the left only from 30 s to 35 s, five levels a second
      const left = Array.from({ length: 300 }, (_, i) => (i >= 150 && i < 175 ? -6 : -40));
      const right = Array.from({ length: 300 }, () => -40);
      answer(fileSource, { step: 0.2, left, right, making: false, complete: true });
      renderEditor();
      await screen.findByTestId('clip-video');
      expect(mockGet).toHaveBeenCalledWith('/api/videos/4/sound-levels', { headers: { 'x-access-token': 'tok' } });
      const lane = await screen.findByTestId('timeline-sound');
      const tops = (testId: string) => {
        const d = within(lane).getByTestId(testId).getAttribute('d') ?? '';
        // Each curve segment's end point
        return [...d.matchAll(/C[^C]*? ([\d.-]+) ([\d.-]+)(?=C|L)/g)].map((m) => [Number(m[1]), Number(m[2])]);
      };
      const leftHalf = tops('timeline-wave-left');
      const rightHalf = tops('timeline-wave-right');
      expect(leftHalf.length).toBeGreaterThan(80);
      // The left half rises above the line, and reaches highest in the loud stretch
      expect(leftHalf.every(([, y]) => y <= 0.5)).toBe(true);
      const highest = leftHalf.reduce((a, b) => (b[1] < a[1] ? b : a));
      expect(highest[0]).toBeGreaterThanOrEqual(29.5);
      expect(highest[0]).toBeLessThanOrEqual(35.5);
      // The right half hangs below it and stays low where only the left was loud
      expect(rightHalf.every(([, y]) => y >= 0.5)).toBe(true);
      expect(Math.max(...rightHalf.map(([, y]) => y))).toBeLessThan(0.5 + 0.1);
      expect(within(lane).getByText('R')).toBeInTheDocument();
      expect(screen.getByTestId('timeline-overview-sound')).toBeInTheDocument();
      expect(screen.getByText('Sound, quiet to loud')).toBeInTheDocument();
    });

    test('mono sound shows the same shape on both sides', async () => {
      const left = Array.from({ length: 300 }, (_, i) => -40 + (i % 20));
      answer(fileSource, { step: 0.2, left, right: null, making: false, complete: true });
      renderEditor();
      const lane = await screen.findByTestId('timeline-sound');
      const flip = (d: string) => d.replace(/([\d.-]+) ([\d.-]+)/g, (_, x, y) => `${x} ${Number((1 - Number(y)).toFixed(3))}`);
      const top = within(lane).getByTestId('timeline-wave-left').getAttribute('d') ?? '';
      const bottom = within(lane).getByTestId('timeline-wave-right').getAttribute('d') ?? '';
      expect(flip(bottom)).toBe(top);
      expect(within(lane).getByText('Mono')).toBeInTheDocument();
    });

    test('while the server reads the sound the lane says so', async () => {
      answer(fileSource, { step: 0.2, left: [], right: null, making: true, complete: false });
      renderEditor();
      expect(await screen.findByText('Reading the sound…')).toBeInTheDocument();
      expect(screen.queryByTestId('timeline-overview-sound')).toBeNull();
    });

    test('no sound lane when the levels cannot be had', async () => {
      mockGet.mockImplementation((url: string) =>
        url.endsWith('/sound-levels')
          ? Promise.reject(new Error('x'))
          : Promise.resolve({ data: url === '/api/clips' ? { clips: [], total: 0 } : fileSource })
      );
      renderEditor();
      await screen.findByTestId('clip-video');
      expect(screen.queryByTestId('timeline-sound')).toBeNull();
    });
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
