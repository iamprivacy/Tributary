import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter } from 'react-router-dom';
import axios from 'axios';
import ClipList from '../ClipList';
import type { Clip } from '../clipsApi';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn(), delete: jest.fn(), isAxiosError: () => false }));

const clip: Clip = {
  id: 7,
  channelId: 'rumble-abc',
  channelName: 'Some Channel',
  videoId: 4,
  videoTitle: 'Evening show',
  title: 'The goal',
  startSeconds: 65,
  endSeconds: 95,
  duration: 31.5,
  exact: true,
  status: 'ready',
  filePath: '/x.mp4',
  fileSize: 1048576,
  errorMessage: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  finishedAt: null,
};

const renderList = (clips: Clip[], onDeleted = jest.fn()) =>
  render(
    <MemoryRouter>
      <ClipList token="tok" clips={clips} showSource onDeleted={onDeleted} />
    </MemoryRouter>
  );

describe('ClipList', () => {
  beforeEach(() => jest.clearAllMocks());

  test('a row shows the range, status and the play and delete controls', () => {
    renderList([clip]);
    expect(screen.getByText('The goal')).toBeInTheDocument();
    expect(screen.getByText(/1:05 to 1:35/)).toBeInTheDocument();
    expect(screen.getByText(/exact cut/)).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play The goal' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete The goal' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Download The goal' })).toHaveAttribute('href', '/api/clips/7/play?token=tok&download=1');
    expect(screen.getByRole('link', { name: 'Some Channel' })).toHaveAttribute('href', '/channel/rumble-abc');
  });

  test('play opens the clip with the token in its url', async () => {
    renderList([clip]);
    await userEvent.click(screen.getByRole('button', { name: 'Play The goal' }));
    expect(screen.getByTestId('clip-video')).toHaveAttribute('src', '/api/clips/7/play?token=tok');
  });

  test('delete asks first, then calls the API and onDeleted', async () => {
    (axios.delete as jest.Mock).mockResolvedValue({ data: { message: 'ok' } });
    const onDeleted = jest.fn();
    renderList([clip], onDeleted);
    await userEvent.click(screen.getByRole('button', { name: 'Delete The goal' }));
    expect(axios.delete).not.toHaveBeenCalled();
    expect(screen.getByText(/Delete this clip\?/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(7));
    expect(axios.delete).toHaveBeenCalledWith('/api/clips/7', { headers: { 'x-access-token': 'tok' } });
  });

  test('Keep closes the question without deleting', async () => {
    renderList([clip]);
    await userEvent.click(screen.getByRole('button', { name: 'Delete The goal' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(axios.delete).not.toHaveBeenCalled();
    expect(screen.queryByText(/Delete this clip\?/)).not.toBeInTheDocument();
  });

  test('a clip being made has no play control and a failed one shows its error', () => {
    renderList([
      { ...clip, id: 1, status: 'making' },
      { ...clip, id: 2, title: 'Broken', status: 'failed', errorMessage: 'The cut came out empty' },
    ]);
    expect(screen.getByText('Making')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play The goal' })).not.toBeInTheDocument();
    expect(screen.getByText('The cut came out empty')).toBeInTheDocument();
  });
});
