import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import PlatformHealthCards from '../components/PlatformHealthCards';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

const health = {
  platforms: [
    { name: 'rumble', channels: 2, recordsLive: true, listsClips: false, lastCheck: '2026-12-01T10:00:00.000Z', lastCheckChannel: 'Some Rumbler' },
    { name: 'kick', channels: 0, recordsLive: true, listsClips: true, lastCheck: null, lastCheckChannel: null },
    { name: 'twitch', channels: 1, recordsLive: true, listsClips: true, lastCheck: null, lastCheckChannel: null },
  ],
  tools: [
    { name: 'ffmpeg', version: '7.1', purpose: 'Merges video', problem: null },
    { name: 'streamlink', version: null, purpose: 'Records live streams', problem: 'Not installed' },
  ],
};

describe('PlatformHealthCards', () => {
  beforeEach(() => {
    mockedAxios.get.mockResolvedValue({ data: health });
  });

  test('shows platform rows with status words and the last check', async () => {
    render(<PlatformHealthCards token="tok" />);
    const rumble = await screen.findByTestId('health-rumble');
    expect(within(rumble).getByText('Rumble')).toBeInTheDocument();
    expect(within(rumble).getByText('Working')).toBeInTheDocument();
    expect(within(rumble).getByText(/2 channels/)).toBeInTheDocument();
    expect(within(rumble).getByText(/Last check: .*\(Some Rumbler\)/)).toBeInTheDocument();
    expect(within(screen.getByTestId('health-twitch')).getByText('Not checked yet')).toBeInTheDocument();
    expect(within(screen.getByTestId('health-kick')).getByText('No channels')).toBeInTheDocument();
    expect(mockedAxios.get).toHaveBeenCalledWith('/api/platform-health', { headers: { 'x-access-token': 'tok' } });
  });

  test('a platform with no channels has a disabled Test button', async () => {
    render(<PlatformHealthCards token="tok" />);
    const kick = await screen.findByTestId('health-kick');
    expect(within(kick).getByRole('button', { name: 'Test' })).toBeDisabled();
  });

  test('Test posts to the platform path and shows the message', async () => {
    mockedAxios.post.mockResolvedValue({
      data: { ok: true, channel: { channelId: 'UC1', uploader: 'Some Rumbler' }, videos: 3, seconds: 1, message: 'Listed 3 videos' },
    });
    render(<PlatformHealthCards token="tok" />);
    const rumble = await screen.findByTestId('health-rumble');
    await userEvent.click(within(rumble).getByRole('button', { name: 'Test' }));
    expect(await within(rumble).findByText(/Some Rumbler: Listed 3 videos/)).toBeInTheDocument();
    expect(mockedAxios.post).toHaveBeenCalledWith('/api/platform-health/rumble/test', {}, { headers: { 'x-access-token': 'tok' } });
  });

  test('a tool without a version shows missing and its problem', async () => {
    render(<PlatformHealthCards token="tok" />);
    expect(await screen.findByText('missing')).toBeInTheDocument();
    expect(screen.getByText('Not installed')).toBeInTheDocument();
    expect(screen.getByText('7.1')).toBeInTheDocument();
  });

  test('a failed load shows an error', async () => {
    mockedAxios.get.mockRejectedValue({ response: { data: { error: 'boom' } } });
    render(<PlatformHealthCards token="tok" />);
    expect(await screen.findByText('boom')).toBeInTheDocument();
  });
});
