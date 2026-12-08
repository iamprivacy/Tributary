import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import axios from 'axios';
import RefreshAllChannels from '../RefreshAllChannels';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe('RefreshAllChannels', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.get.mockResolvedValue({ data: { status: 'idle' } });
  });

  test('starts a refresh and shows progress', async () => {
    mockedAxios.post.mockResolvedValue({ data: { status: 'running', total: 4, done: 1, failed: 0, current: ['Alpha'] } });
    render(<RefreshAllChannels token="t" />);
    fireEvent.click(screen.getByRole('button', { name: /refresh all/i }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Refreshing channels: 1 of 4, now Alpha'));
    expect(mockedAxios.post).toHaveBeenCalledWith('/api/channels/refresh-all', null, expect.anything());
    expect(screen.getByRole('button', { name: /refresh all/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument();
  });

  test('summarises a finished run', async () => {
    mockedAxios.get.mockResolvedValue({ data: { status: 'complete', total: 3, done: 3, failed: 1, newVideos: 5 } });
    render(<RefreshAllChannels token="t" />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Refreshed 3 of 3 channels, 5 new videos, 1 failed'));
  });

  test('says when YouTube throttling stopped the run', async () => {
    mockedAxios.get.mockResolvedValue({ data: { status: 'cancelled', total: 9, done: 2, failed: 1, newVideos: 0, throttled: true } });
    render(<RefreshAllChannels token="t" />);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      'Stopped 2 of 9 channels, 0 new videos, 1 failed. YouTube is limiting this server, so the rest were left for later.'
    ));
  });
});
