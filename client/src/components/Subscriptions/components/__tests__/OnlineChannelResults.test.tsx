import React from 'react';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import axios from 'axios';
import OnlineChannelResults from '../OnlineChannelResults';
import { renderWithProviders } from '../../../../test-utils';

jest.mock('axios', () => {
  const actual = jest.requireActual('axios');
  return { ...actual, post: jest.fn(), isCancel: actual.isCancel };
});

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

const mockPost = axios.post as jest.Mock;

const twitchResult = {
  channelId: 'twitch-1', name: 'Tim', handle: 'tim', url: 'https://www.twitch.tv/tim', thumbnailUrl: null,
  subscriberCount: 5, videoCount: null, description: null, subscribed: false, platform: 'twitch',
};

const renderResults = (query: string) => {
  const onSubscribe = jest.fn();
  const onError = jest.fn();
  renderWithProviders(<OnlineChannelResults token="t" query={query} onSubscribe={onSubscribe} onError={onError} />);
  return { onSubscribe, onError };
};

describe('OnlineChannelResults', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    window.sessionStorage.clear();
  });

  test('back on the same search shows its results again without searching', async () => {
    mockPost.mockResolvedValueOnce({ data: { results: [twitchResult], errors: {} } });
    const { unmount } = renderWithProviders(
      <OnlineChannelResults token="t" query="tim" onSubscribe={jest.fn()} onError={jest.fn()} />
    );
    expect(await screen.findByText('Tim')).toBeInTheDocument();
    unmount();
    mockPost.mockClear();

    renderResults('tim');
    expect(screen.getByText('Tim')).toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('shows nothing without a query', () => {
    renderResults('');
    expect(screen.queryByText('Found online')).not.toBeInTheDocument();
    expect(mockPost).not.toHaveBeenCalled();
  });

  test('searches every site for a name and names the sites that failed', async () => {
    mockPost.mockResolvedValueOnce({ data: { results: [twitchResult], errors: { kick: 'Could not reach Kick' } } });
    renderResults('tim');

    expect(await screen.findByText('Tim')).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith('/api/channels/search', { query: 'tim', count: 10 }, expect.anything());
    expect(screen.getByText('Could not search Kick just now.')).toBeInTheDocument();
  });

  test('Follow hands the result to the page', async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValueOnce({ data: { results: [twitchResult], errors: {} } });
    const { onSubscribe } = renderResults('tim');

    await user.click(await screen.findByRole('button', { name: 'Follow Tim' }));
    expect(onSubscribe).toHaveBeenCalledWith(twitchResult);
  });

  test('opening a result stores it, then shows its channel page', async () => {
    const user = userEvent.setup();
    mockPost
      .mockResolvedValueOnce({ data: { results: [twitchResult], errors: {} } })
      .mockResolvedValueOnce({ data: { status: 'success', channelInfo: { id: 'twitch-1', url: twitchResult.url, enabled: false } } });
    renderResults('tim');

    await user.click(await screen.findByRole('button', { name: 'View Tim on Twitch' }));

    expect(mockPost).toHaveBeenLastCalledWith('/addchannelinfo', { url: 'https://www.twitch.tv/tim' }, expect.anything());
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/channel/twitch-1'));
  });

  test('a result that cannot be opened is reported', async () => {
    const user = userEvent.setup();
    mockPost
      .mockResolvedValueOnce({ data: { results: [twitchResult], errors: {} } })
      .mockRejectedValueOnce(new Error('nope'));
    const { onError } = renderResults('tim');

    await user.click(await screen.findByRole('button', { name: 'View Tim on Twitch' }));

    await waitFor(() => expect(onError).toHaveBeenCalled());
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  test('a link is read as that one channel, which opens straight away', async () => {
    const user = userEvent.setup();
    mockPost.mockResolvedValueOnce({ data: { status: 'success', channelInfo: {
      id: 'kick-9', uploader: 'Kicker', url: 'https://kick.com/kicker', platform: 'kick', enabled: false,
    } } });
    renderResults('https://kick.com/kicker');

    expect(await screen.findByText('Kicker')).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith('/addchannelinfo', { url: 'https://kick.com/kicker' }, expect.anything());
    expect(mockPost).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'View Kicker on Kick' }));
    expect(mockNavigate).toHaveBeenCalledWith('/channel/kick-9');
  });
});
