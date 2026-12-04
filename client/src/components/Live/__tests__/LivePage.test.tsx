import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import axios from 'axios';
import LivePage from '../LivePage';
import { liveChannelCount } from '../useLiveStatus';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), isAxiosError: () => false }));
// The stage is the clip editor, tested on its own; here it only shows which video it was given
jest.mock('../../Clips/ClipEditor', () => ({
  __esModule: true,
  default: ({ videoId }: { videoId: number }) => <div data-testid="stage">editor {videoId}</div>,
}));
jest.mock('hls.js', () => ({ __esModule: true, default: { isSupported: () => false } }));

const mockGet = axios.get as jest.Mock;
const mockPost = axios.post as jest.Mock;

const recording = (videoId: number, name: string, extra = {}) => ({
  videoId,
  title: `${name} show`,
  thumbnailUrl: null,
  channel: { id: `ch-${videoId}`, name, platform: 'kick' },
  state: 'recording',
  recordingSince: new Date(Date.now() - 65000).toISOString(),
  bytes: 1048576,
  ...extra,
});
const liveChannel = { channel: { id: 'kick-x', name: 'Kick One', platform: 'kick' }, title: 'On air', url: 'https://kick.com/one', recording: false, waiting: false };
const headers = { headers: { 'x-access-token': 't' } };

describe('LivePage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('asks for a fresh check on opening and shows every recording on the wall, none on the stage', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording(4, 'First'), recording(5, 'Second')], live: [liveChannel] } });
    render(<LivePage token="t" />);

    expect(await screen.findAllByTestId('live-tile')).toHaveLength(2);
    // seen=1: the page shows the watched streams, which keeps them from stopping by themselves
    expect(mockGet).toHaveBeenCalledWith('/api/live?refresh=1&seen=1', headers);
    expect(screen.queryByTestId('stage')).not.toBeInTheDocument();
    expect(screen.getByText('Recording now • 2')).toBeInTheDocument();
    expect(within(screen.getByTestId('live-channel')).getByText('Kick One')).toBeInTheDocument();
  });

  test('picking a recording opens it on the stage, takes it off the wall, and back returns it', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording(4, 'First'), recording(5, 'Second')], live: [] } });
    render(<LivePage token="t" />);
    await screen.findAllByTestId('live-tile');

    await userEvent.click(screen.getByRole('button', { name: 'Watch Second' }));
    expect(screen.getByTestId('stage')).toHaveTextContent('editor 5');
    expect(screen.queryByRole('button', { name: 'Watch Second' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Watch First' }));
    expect(screen.getByTestId('stage')).toHaveTextContent('editor 4');
    expect(screen.getByRole('button', { name: 'Watch Second' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Back to the wall' }));
    expect(screen.queryByTestId('stage')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('live-tile')).toHaveLength(2);
  });

  test('a pasted link starts a recording and takes the stage', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [], live: [] } });
    mockPost.mockResolvedValue({ data: { videoId: 9 } });
    render(<LivePage token="t" />);
    expect(await screen.findByText(/Nobody you follow is live right now/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record' })).toBeDisabled();

    await userEvent.type(screen.getByLabelText('Stream or channel link'), ' https://kick.com/guy ');
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));

    expect(mockPost).toHaveBeenCalledWith('/api/live/record', { url: 'https://kick.com/guy' }, headers);
    expect(await screen.findByTestId('stage')).toHaveTextContent('editor 9');
    expect(screen.getByLabelText('Stream or channel link')).toHaveValue('');
  });

  test('a refusal is shown and the link kept', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [], live: [] } });
    mockPost.mockRejectedValue({ response: { status: 409, data: { error: 'Guy is not live right now.' } } });
    render(<LivePage token="t" />);
    await screen.findByText(/Nobody you follow/);

    await userEvent.type(screen.getByLabelText('Stream or channel link'), 'https://kick.com/guy');
    await userEvent.click(screen.getByRole('button', { name: 'Record' }));

    expect(await screen.findByText('Guy is not live right now.')).toBeInTheDocument();
    expect(screen.getByLabelText('Stream or channel link')).toHaveValue('https://kick.com/guy');
    expect(screen.queryByTestId('stage')).not.toBeInTheDocument();
  });

  test('a followed channel that is live is recorded by its id', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [], live: [liveChannel] } });
    mockPost.mockResolvedValue({ data: { videoId: 12 } });
    render(<LivePage token="t" />);

    const card = await screen.findByTestId('live-channel');
    expect(within(card).getByRole('link', { name: 'Open Kick One on its site' })).toHaveAttribute('href', 'https://kick.com/one');
    await userEvent.click(within(card).getByRole('button', { name: 'Record' }));

    expect(mockPost).toHaveBeenCalledWith('/api/live/record', { channelId: 'kick-x' }, headers);
    expect(await screen.findByTestId('stage')).toHaveTextContent('editor 12');
  });

  test('a followed channel that is live, or a pasted link, can be watched instead of recorded', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [], live: [liveChannel] } });
    mockPost.mockResolvedValue({ data: { videoId: 12 } });
    render(<LivePage token="t" />);

    const card = await screen.findByTestId('live-channel');
    await userEvent.click(within(card).getByRole('button', { name: 'Watch' }));
    expect(mockPost).toHaveBeenCalledWith('/api/live/watch', { channelId: 'kick-x' }, headers);
    expect(await screen.findByTestId('stage')).toHaveTextContent('editor 12');

    await userEvent.type(screen.getByLabelText('Stream or channel link'), 'https://kick.com/guy');
    await userEvent.click(screen.getAllByRole('button', { name: 'Watch' })[0]);
    expect(mockPost).toHaveBeenLastCalledWith('/api/live/watch', { url: 'https://kick.com/guy' }, headers);
  });

  test('a watch says it is not saved, is counted apart from the recordings, and can be kept', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording(4, 'First'), recording(5, 'Second', { watch: true })], live: [] } });
    mockPost.mockResolvedValue({ data: { videoId: 5 } });
    render(<LivePage token="t" />);

    expect(await screen.findByText('Recording now • 1, Watching • 1')).toBeInTheDocument();
    const tile = screen.getByRole('button', { name: 'Watch Second' });
    expect(within(tile).getByText(/^Watching 0:01:0\d$/)).toBeInTheDocument();
    await userEvent.click(tile);
    expect(screen.getByText(/^Watching 0:01:0\d • 1(\.0+)? MB • not saved$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/live/5/keep', null, headers));
  });

  test('stopping a watch asks first; once it is gone the stage closes and says nothing was saved', async () => {
    mockGet.mockResolvedValueOnce({ data: { recordings: [recording(5, 'Second', { watch: true })], live: [] } });
    mockGet.mockResolvedValue({ data: { recordings: [], live: [] } });
    mockPost.mockResolvedValue({ data: {} });
    render(<LivePage token="t" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Watch Second' }));

    await userEvent.click(screen.getByRole('button', { name: 'Stop watching' }));
    expect(screen.getByText(/Nothing is saved\./)).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
    await userEvent.click(screen.getAllByRole('button', { name: 'Stop watching' }).at(-1) as HTMLElement);

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/live/5/stop', null, headers));
    await waitFor(() => expect(screen.queryByTestId('stage')).not.toBeInTheDocument());
    expect(screen.getByText('Stopped watching. Nothing was saved.')).toBeInTheDocument();
  });

  test('a watched stream that ended stays open to keep or stop', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording(5, 'Second', { watch: true, state: 'ended' })], live: [] } });
    render(<LivePage token="t" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Watch Second' }));

    expect(screen.getByText(/The stream ended\. Keep what you watched/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop watching' })).toBeInTheDocument();
  });

  test('stopping asks first, then stops the recording on the stage', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording(4, 'First')], live: [] } });
    mockPost.mockResolvedValue({ data: {} });
    render(<LivePage token="t" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Watch First' }));

    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(mockPost).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Stop and save' }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/live/4/stop', null, headers));
  });

  test('a recording also downloaded from the start says so on its tile and on the stage', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording(4, 'First', { fromStart: 'capturing' }), recording(5, 'Second', { fromStart: 'failed' })], live: [] } });
    render(<LivePage token="t" />);
    expect(within(await screen.findByRole('button', { name: 'Watch First' })).getByText(/from the start/)).toBeInTheDocument();
    expect(within(screen.getByRole('button', { name: 'Watch Second' })).queryByText(/from the start/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Watch First' }));
    expect(screen.getByText(/Also downloading from the start/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Watch Second' }));
    expect(screen.getByText(/From the start not available/)).toBeInTheDocument();
  });

  test('the stage keeps a recording after it is saved and leaves the wall', async () => {
    mockGet.mockResolvedValueOnce({ data: { recordings: [recording(4, 'First')], live: [] } });
    mockGet.mockResolvedValue({ data: { recordings: [], live: [] } });
    mockPost.mockResolvedValue({ data: {} });
    render(<LivePage token="t" />);
    await userEvent.click(await screen.findByRole('button', { name: 'Watch First' }));

    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop and save' }));

    await waitFor(() => expect(screen.queryByTestId('live-tile')).not.toBeInTheDocument());
    expect(screen.getByTestId('stage')).toHaveTextContent('editor 4');
  });
});

describe('liveChannelCount', () => {
  test('counts each channel once: followed ones that are live, and any other being recorded', () => {
    expect(liveChannelCount(null)).toBe(0);
    expect(liveChannelCount({
      recordings: [
        recording(4, 'Followed', { channel: { id: 'kick-x', name: 'Kick One', platform: 'kick' } }),
        recording(5, 'Pasted'),
        recording(6, 'Saving', { state: 'saving' }),
      ] as any,
      live: [liveChannel],
    })).toBe(2);
  });
});
