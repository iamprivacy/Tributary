import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import axios from 'axios';
import LiveRecordings from '../LiveRecordings';
import WebSocketContext from '../../../contexts/WebSocketContext';

jest.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: any) => <a href={to} {...rest}>{children}</a>,
}));
jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), isAxiosError: () => false }));

const mockGet = axios.get as jest.Mock;
const mockPost = axios.post as jest.Mock;

const recording = {
  videoId: 4,
  title: 'Evening show',
  channel: { id: 'rumble-abc', name: 'Some Channel', platform: 'rumble' },
  state: 'recording',
  recordingSince: new Date(Date.now() - 3725000).toISOString(),
  bytes: 1048576,
};
const emptyStatus = { recordings: [], live: [] };

const subscribers: Array<{ filter: (m: any) => boolean; callback: (m: any) => void }> = [];
const ws = {
  socket: null,
  subscribe: (filter: any, callback: any) => subscribers.push({ filter, callback }),
  unsubscribe: (callback: any) => {
    const i = subscribers.findIndex((s) => s.callback === callback);
    if (i >= 0) subscribers.splice(i, 1);
  },
};

const send = (message: any) =>
  act(() => {
    // As the provider does: the filter sees the message, the callback gets its payload
    subscribers.filter((s) => s.filter(message)).forEach((s) => s.callback(message.payload));
  });

const renderPanel = () =>
  render(
    <WebSocketContext.Provider value={ws}>
      <LiveRecordings token="t" />
    </WebSocketContext.Provider>
  );

describe('LiveRecordings', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    subscribers.length = 0;
  });

  test('renders a row per recording and the live channels that wait', async () => {
    mockGet.mockResolvedValue({
      data: {
        recordings: [recording],
        live: [{ channel: { id: 'kick-x', name: 'Kick One', platform: 'kick' }, title: 't', recording: false, waiting: true }],
      },
    });
    renderPanel();
    expect(await screen.findByText('Some Channel')).toHaveAttribute('href', '/channel/rumble-abc');
    expect(screen.getByText('Evening show')).toBeInTheDocument();
    expect(screen.getByText(/Recording • 1:02:0\d • 1\.00 MB/)).toBeInTheDocument();
    expect(screen.getByText('Live, waiting for a free slot')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/live', { headers: { 'x-access-token': 't' } });
  });

  test('every recording row links to the clip editor', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording, { ...recording, videoId: 5, state: 'saving' }], live: [] } });
    renderPanel();
    const links = await screen.findAllByRole('link', { name: /Watch and clip Evening show/ });
    expect(links.map((l) => l.getAttribute('href'))).toEqual(['/clip/4', '/clip/5']);
    expect(screen.getAllByText('Watch and clip')).toHaveLength(2);
  });

  test('Stop asks first, then posts', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording], live: [] } });
    mockPost.mockResolvedValue({ data: { message: 'ok' } });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(mockPost).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Stop and save' }));
    expect(mockPost).toHaveBeenCalledWith('/api/live/4/stop', null, { headers: { 'x-access-token': 't' } });
  });

  test('a watched stream says it is not saved, and its Stop says nothing is kept', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [{ ...recording, watch: true }], live: [] } });
    mockPost.mockResolvedValue({ data: { message: 'ok' } });
    renderPanel();
    expect(await screen.findByText(/^Watching • 1:02:0\d • .* • not saved$/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(screen.getByText(/Nothing is saved\./)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop watching' }));
    expect(mockPost).toHaveBeenCalledWith('/api/live/4/stop', null, { headers: { 'x-access-token': 't' } });
  });

  test('a progress message updates the bytes', async () => {
    mockGet.mockResolvedValue({ data: { recordings: [recording], live: [] } });
    renderPanel();
    await screen.findByText('Some Channel');
    send({ source: 'live', type: 'recordingProgress', payload: { videoId: 4, state: 'recording', bytes: 5 * 1048576 } });
    expect(screen.getByText(/5\.00 MB/)).toBeInTheDocument();
  });

  test('recordingsUpdated fetches the status again', async () => {
    mockGet.mockResolvedValue({ data: emptyStatus });
    renderPanel();
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
    send({ source: 'live', type: 'recordingsUpdated', payload: {} });
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
  });

  test('renders nothing without recordings or live channels', async () => {
    mockGet.mockResolvedValue({ data: emptyStatus });
    const { container } = renderPanel();
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
