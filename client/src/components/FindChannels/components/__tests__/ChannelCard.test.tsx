import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import ChannelCard from '../ChannelCard';
import { ChannelSearchResult } from '../../types';

const base: ChannelSearchResult = {
  channelId: 'UCa',
  name: 'Alpha Channel',
  handle: '@alpha',
  url: 'https://www.youtube.com/channel/UCa',
  thumbnailUrl: 'https://yt3.ggpht.com/a=s176',
  subscriberCount: 2420000,
  videoCount: 312,
  description: 'About alpha',
  subscribed: false,
};

const renderCard = (overrides: Partial<ChannelSearchResult> = {}, props: Partial<React.ComponentProps<typeof ChannelCard>> = {}) => {
  const onClick = jest.fn();
  const onSubscribe = jest.fn();
  render(<ChannelCard result={{ ...base, ...overrides }} onClick={onClick} onSubscribe={onSubscribe} {...props} />);
  return { onClick, onSubscribe };
};

describe('ChannelCard', () => {
  test('renders name, handle, and formatted counts', () => {
    renderCard();

    expect(screen.getByText('Alpha Channel')).toBeInTheDocument();
    expect(screen.getByText('@alpha')).toBeInTheDocument();
    expect(screen.getByText('2.4M subscribers')).toBeInTheDocument();
    expect(screen.getByText('312 videos')).toBeInTheDocument();
  });

  test('omits subscriber and video counts when null', () => {
    renderCard({ subscriberCount: null, videoCount: null, handle: null });

    expect(screen.queryByText(/subscribers/)).not.toBeInTheDocument();
    expect(screen.queryByText(/videos/)).not.toBeInTheDocument();
    expect(screen.queryByText(/@/)).not.toBeInTheDocument();
  });

  test('marks the card with its site, YouTube when none is given', () => {
    renderCard();
    expect(screen.getByRole('img', { name: 'YouTube' })).toBeInTheDocument();
  });

  test('clicking the card opens the channel', () => {
    const { onClick, onSubscribe } = renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'View Alpha Channel on YouTube' }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubscribe).not.toHaveBeenCalled();
  });

  test('Subscribe subscribes without opening the channel', () => {
    const { onClick, onSubscribe } = renderCard();

    fireEvent.click(screen.getByRole('button', { name: 'Subscribe Alpha Channel' }));

    expect(onSubscribe).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  test('a subscribed channel shows a disabled Subscribed button', () => {
    renderCard({ subscribed: true });
    expect(screen.getByRole('button', { name: 'Subscribed to Alpha Channel' })).toBeDisabled();
  });

  test('Twitch and Kick channels are followed, with followers', () => {
    renderCard({ platform: 'kick', url: 'https://kick.com/alpha', subscriberCount: 77, videoCount: null });

    expect(screen.getByRole('button', { name: 'Follow Alpha Channel' })).toBeEnabled();
    expect(screen.getByText('77 followers')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Kick' })).toBeInTheDocument();
  });

  test('links to the channel on its own site outside the card action', () => {
    const { onClick } = renderCard({ platform: 'rumble', url: 'https://rumble.com/c/alpha' });

    const link = screen.getByRole('link', { name: 'Open Alpha Channel in Rumble' });
    expect(link).toHaveAttribute('href', 'https://rumble.com/c/alpha');
    fireEvent.click(link);
    expect(onClick).not.toHaveBeenCalled();
  });

  test('links YouTube channels to YouTube', () => {
    renderCard();
    expect(screen.getByRole('link', { name: 'Open Alpha Channel in YouTube' })).toHaveAttribute(
      'href',
      'https://www.youtube.com/channel/UCa'
    );
  });

  test('shows progress and blocks a second click while the channel opens', () => {
    renderCard({}, { opening: true });

    expect(screen.getByLabelText('Opening Alpha Channel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View Alpha Channel on YouTube' })).toHaveAttribute('aria-disabled', 'true');
  });

  test('avatar image lazy-loads to avoid bursting the thumbnail CDN', () => {
    renderCard();
    expect(screen.getByAltText('Alpha Channel')).toHaveAttribute('loading', 'lazy');
  });
});
