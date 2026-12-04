import React from 'react';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import ChannelStorageRing, { formatStorage } from '../ChannelStorageRing';
import { renderWithProviders } from '../../../../test-utils';

jest.mock('axios', () => ({ get: jest.fn() }));
jest.mock('../../../../hooks/useContainerWidth', () => ({
  useContainerWidth: () => [jest.fn(), 1000],
}));

const axios = require('axios');
const GB = 1024 ** 3;

function renderRing(listTabs = ['videos', 'shorts', 'streams']) {
  const onShowKind = jest.fn();
  renderWithProviders(
    <ChannelStorageRing channelId="UC1" token="token-1" platform="youtube" pictureSrc="/pic.jpg"
      listTabs={listTabs} onShowKind={onShowKind}>
      {() => <h2>Bodycam Files</h2>}
    </ChannelStorageRing>
  );
  return { onShowKind };
}

const answer = (kinds: Array<{ key: string; bytes: number; files: number }>) =>
  axios.get.mockResolvedValue({ data: { totalBytes: kinds.reduce((sum, kind) => sum + kind.bytes, 0), kinds } });

beforeEach(() => jest.clearAllMocks());

describe('ChannelStorageRing', () => {
  test('the key lists only the kinds the channel has on disk', async () => {
    answer([{ key: 'videos', bytes: 30 * GB, files: 3 }, { key: 'saved_clips', bytes: 10 * GB, files: 1 }]);
    renderRing();

    const key = await screen.findByRole('list', { name: 'Storage by kind' });

    expect(axios.get).toHaveBeenCalledWith('/api/channels/UC1/storage', { headers: { 'x-access-token': 'token-1' } });
    expect(within(key).getAllByRole('listitem')).toHaveLength(2);
    expect(within(key).getByText('3 videos · 75%')).toBeInTheDocument();
    expect(within(key).getByText('1 saved clip · 25%')).toBeInTheDocument();
    expect(within(key).queryByText('MP3')).not.toBeInTheDocument();
  });

  test('a kind the list shows opens it; saved clips go to the Clips page; other kinds are only shown', async () => {
    answer([
      { key: 'videos', bytes: 30 * GB, files: 3 }, { key: 'clips', bytes: 2 * GB, files: 2 },
      { key: 'mp3', bytes: GB, files: 1 }, { key: 'saved_clips', bytes: GB, files: 1 },
    ]);
    const { onShowKind } = renderRing(['videos']);

    await userEvent.click(await screen.findByRole('button', { name: /^Videos/ }));

    expect(onShowKind).toHaveBeenCalledWith('videos');
    expect(screen.getByRole('link', { name: /^Saved clips/ })).toHaveAttribute('href', '/clips?channel_id=UC1');
    expect(screen.queryByRole('button', { name: /^Clips/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^MP3/ })).not.toBeInTheDocument();
  });

  test('pointing at a kind shows its size in the band on the picture', async () => {
    answer([{ key: 'videos', bytes: 30 * GB, files: 3 }, { key: 'shorts', bytes: 2 * GB, files: 4 }]);
    renderRing();

    await userEvent.hover(await screen.findByRole('button', { name: /^Shorts/ }));

    expect(screen.getByTestId('channel-storage-total')).toHaveTextContent('2.0 GB shorts');
  });

  test('a channel with nothing downloaded has an empty ring and no key', async () => {
    answer([]);
    renderRing();

    expect(await screen.findByText('Nothing on disk yet')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Storage by kind' })).not.toBeInTheDocument();
  });

  test('a failed request leaves the ring without a total', async () => {
    axios.get.mockRejectedValue(new Error('down'));
    renderRing();

    expect(await screen.findByRole('heading', { name: 'Bodycam Files' })).toBeInTheDocument();
    expect(screen.queryByTestId('channel-storage-total')).not.toBeInTheDocument();
  });

  test('sizes read in the unit that fits', () => {
    expect(formatStorage(412.6 * GB)).toBe('413 GB');
    expect(formatStorage(9.84 * GB)).toBe('9.8 GB');
    expect(formatStorage(250 * 1024 * 1024)).toBe('250 MB');
    expect(formatStorage(1.5 * 1024 * GB)).toBe('1.50 TB');
  });
});
