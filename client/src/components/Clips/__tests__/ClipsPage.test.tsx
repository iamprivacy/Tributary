import React from 'react';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import ClipsPage from '../ClipsPage';
import WebSocketContext from '../../../contexts/WebSocketContext';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn(), isAxiosError: () => false }));
const mockGet = axios.get as jest.Mock;

const clip = (id: number, title: string) => ({
  id, channelId: 'UC123', channelName: 'Some Channel', videoId: 4, videoTitle: 'Evening show', title,
  startSeconds: 0, endSeconds: 30, duration: 30, exact: false, status: 'ready', filePath: '/x.mp4', fileSize: 10,
  errorMessage: null, createdAt: '2026-12-01T10:00:00.000Z', finishedAt: null,
});

const subscribers: Array<{ filter: (m: any) => boolean; callback: (m: any) => void }> = [];
const ws = {
  socket: null,
  subscribe: (filter: any, callback: any) => subscribers.push({ filter, callback }),
  unsubscribe: (callback: any) => {
    const i = subscribers.findIndex((s) => s.callback === callback);
    if (i >= 0) subscribers.splice(i, 1);
  },
};

const renderPage = (url = '/clips') =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <WebSocketContext.Provider value={ws}>
        <ClipsPage token="tok" />
      </WebSocketContext.Provider>
    </MemoryRouter>
  );

describe('ClipsPage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    subscribers.length = 0;
  });

  test('loads the list and shows the total', async () => {
    mockGet.mockResolvedValue({ data: { clips: [clip(1, 'First'), clip(2, 'Second')], total: 7 } });
    renderPage();
    expect(await screen.findByText('First')).toBeInTheDocument();
    expect(screen.getByText('Second')).toBeInTheDocument();
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/clips', { headers: { 'x-access-token': 'tok' }, params: { channel_id: undefined, limit: 50 } });
    expect(screen.getByRole('button', { name: 'Show more' })).toBeInTheDocument();
  });

  test('?channel_id= filters and shows the channel chip', async () => {
    mockGet.mockResolvedValue({ data: { clips: [clip(1, 'First')], total: 1 } });
    renderPage('/clips?channel_id=UC123');
    expect(await screen.findByText('Channel: Some Channel')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/clips', expect.objectContaining({ params: { channel_id: 'UC123', limit: 50 } }));
  });

  test('a clipsUpdated broadcast reloads the list', async () => {
    mockGet.mockResolvedValue({ data: { clips: [clip(1, 'First')], total: 1 } });
    renderPage();
    await screen.findByText('First');
    const message = { destination: 'broadcast', source: 'clips', type: 'clipsUpdated', payload: {} };
    expect(subscribers.some((s) => s.filter({ ...message, source: 'live' }))).toBe(false);
    mockGet.mockClear();
    act(() => subscribers.filter((s) => s.filter(message)).forEach((s) => s.callback(message)));
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(1));
  });

  test('an error from the server is shown', async () => {
    mockGet.mockRejectedValue(new Error('x'));
    renderPage();
    expect(await screen.findByText('Could not load the clips')).toBeInTheDocument();
  });
});
