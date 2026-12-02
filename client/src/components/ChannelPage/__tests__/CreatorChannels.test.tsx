import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import CreatorChannels from '../CreatorChannels';

jest.mock('axios', () => ({ get: jest.fn() }));
const mockGet = axios.get as jest.Mock;

const creators = [
  {
    id: 1,
    name: 'Ada',
    channels: [
      { channel_id: 'UC1', uploader: 'Ada on YouTube', platform: 'youtube' },
      { channel_id: 'rumble-ada', uploader: 'Ada on Rumble', platform: 'rumble' },
      { channel_id: 'twitch-ada', uploader: 'Ada on Twitch', platform: 'twitch' },
    ],
  },
  { id: 2, name: 'Bo', channels: [{ channel_id: 'kick-bo', uploader: 'Bo', platform: 'kick' }] },
];

const renderIt = (creatorId: number, channelId: string) =>
  render(
    <MemoryRouter>
      <CreatorChannels creatorId={creatorId} channelId={channelId} token="tok" />
    </MemoryRouter>
  );

describe('CreatorChannels', () => {
  beforeEach(() => {
    mockGet.mockReset();
  });

  test('shows the name and links the other channels with their platform icons', async () => {
    mockGet.mockResolvedValue({ data: creators });
    renderIt(1, 'UC1');

    expect(await screen.findByText('Ada')).toBeInTheDocument();
    expect(mockGet).toHaveBeenCalledWith('/api/creators', { headers: { 'x-access-token': 'tok' } });
    expect(screen.getByText('Also on')).toBeInTheDocument();

    const rumble = screen.getByRole('link', { name: /Ada on Rumble/ });
    expect(rumble).toHaveAttribute('href', '/channel/rumble-ada');
    expect(within(rumble).getByRole('img', { name: 'Rumble' })).toBeInTheDocument();
    const twitch = screen.getByRole('link', { name: /Ada on Twitch/ });
    expect(twitch).toHaveAttribute('href', '/channel/twitch-ada');
    expect(within(twitch).getByRole('img', { name: 'Twitch' })).toBeInTheDocument();
  });

  test('leaves the current channel out', async () => {
    mockGet.mockResolvedValue({ data: creators });
    renderIt(1, 'UC1');
    await screen.findByText('Ada');
    expect(screen.queryByRole('link', { name: /Ada on YouTube/ })).not.toBeInTheDocument();
  });

  test('a creator with no other channel shows the name only', async () => {
    mockGet.mockResolvedValue({ data: creators });
    renderIt(2, 'kick-bo');
    expect(await screen.findByText('Bo')).toBeInTheDocument();
    expect(screen.queryByText('Also on')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  test('renders nothing when the request fails, and when the creator is not in the list', async () => {
    mockGet.mockRejectedValue(new Error('down'));
    const { container, unmount } = renderIt(1, 'UC1');
    await waitFor(() => expect(mockGet).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();

    mockGet.mockResolvedValue({ data: creators });
    const { container: second } = renderIt(99, 'UC1');
    await waitFor(() => expect(mockGet).toHaveBeenCalledTimes(2));
    expect(second).toBeEmptyDOMElement();
  });
});
