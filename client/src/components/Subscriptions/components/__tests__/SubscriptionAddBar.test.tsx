import React from 'react';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import SubscriptionAddBar from '../SubscriptionAddBar';
import { renderWithProviders } from '../../../../test-utils';

const baseProps = {
  url: '',
  onUrlChange: jest.fn(),
  onSearchNow: jest.fn(),
  onAddPlaylist: jest.fn(),
  onImport: jest.fn(),
  isAddingChannel: false,
};

describe('SubscriptionAddBar', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('channels mode', () => {
    const placeholder = 'Channel name, link (YouTube, Rumble, Twitch, Kick, Odysee and BitChute) or @handle';

    test('shows the channel input and Import button, with no Channel button', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="x" />);

      expect(screen.getByPlaceholderText(placeholder)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /import/i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^channel$/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^playlist$/i })).not.toBeInTheDocument();
    });

    test('calls onImport when the Import button is clicked', async () => {
      const user = userEvent.setup();
      const onImport = jest.fn();
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="x" onImport={onImport} />);

      await user.click(screen.getByRole('button', { name: /import/i }));
      expect(onImport).toHaveBeenCalledTimes(1);
    });

    test('explains the lookup while it runs', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="x" isAddingChannel />);
      expect(screen.getByRole('status')).toHaveTextContent(
        'Looking up channel on YouTube... this can take a few seconds.'
      );
    });

    test('names the site of the link being looked up', () => {
      renderWithProviders(
        <SubscriptionAddBar {...baseProps} mode="channels" url="https://rumble.com/c/x" isAddingChannel />
      );
      expect(screen.getByRole('status')).toHaveTextContent('Looking up channel on Rumble...');
    });

    test('names the site of a result being subscribed to, not the typed text', () => {
      renderWithProviders(
        <SubscriptionAddBar {...baseProps} mode="channels" url="tim" lookupUrl="https://kick.com/tim" isAddingChannel />
      );
      expect(screen.getByRole('status')).toHaveTextContent('Looking up channel on Kick...');
    });

    test('shows no lookup status when idle', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="x" />);
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    test('labels the input as both search and add', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" />);
      expect(screen.getByLabelText('Search or add a channel')).toBeInTheDocument();
    });

    test('turns off browser spellcheck, since channel names are not dictionary words', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" />);
      expect(screen.getByLabelText('Search or add a channel')).toHaveAttribute('spellcheck', 'false');
    });

    test.each(['linus tech', '@x', 'https://youtube.com/@x'])('searches online at once on Enter for %s', async (url) => {
      const user = userEvent.setup();
      const onSearchNow = jest.fn();
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url={url} onSearchNow={onSearchNow} />);

      await user.type(screen.getByLabelText('Search or add a channel'), '{Enter}');
      expect(onSearchNow).toHaveBeenCalledTimes(1);
    });

    test('does nothing on Enter when the input is empty', async () => {
      const user = userEvent.setup();
      const onSearchNow = jest.fn();
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="" onSearchNow={onSearchNow} />);

      await user.type(screen.getByLabelText('Search or add a channel'), '{Enter}');
      expect(onSearchNow).not.toHaveBeenCalled();
    });
  });

  describe('playlists mode', () => {
    test('shows the playlist input and Playlist button, and hides Import', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="playlists" url="x" />);

      expect(screen.getByPlaceholderText('Paste a playlist URL')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^playlist$/i })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /import/i })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^channel$/i })).not.toBeInTheDocument();
    });

    test('calls onAddPlaylist when the Playlist button is clicked', async () => {
      const user = userEvent.setup();
      const onAddPlaylist = jest.fn();
      renderWithProviders(
        <SubscriptionAddBar
          {...baseProps}
          mode="playlists"
          url="https://youtube.com/playlist?list=PL"
          onAddPlaylist={onAddPlaylist}
        />
      );

      await user.click(screen.getByRole('button', { name: /^playlist$/i }));
      expect(onAddPlaylist).toHaveBeenCalledTimes(1);
    });

    test('disables the Playlist button when the input is empty', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="playlists" url="" />);
      expect(screen.getByRole('button', { name: /^playlist$/i })).toBeDisabled();
    });

    test('submits a playlist on Enter', async () => {
      const user = userEvent.setup();
      const onAddPlaylist = jest.fn();
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="playlists" url="x" onAddPlaylist={onAddPlaylist} />);

      await user.type(screen.getByPlaceholderText('Paste a playlist URL'), '{Enter}');
      expect(onAddPlaylist).toHaveBeenCalledTimes(1);
    });
  });

  describe('clear button', () => {
    test('empties the input when clicked', async () => {
      const user = userEvent.setup();
      const onUrlChange = jest.fn();
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="linus" onUrlChange={onUrlChange} />);

      await user.click(screen.getByRole('button', { name: 'Clear' }));
      expect(onUrlChange).toHaveBeenCalledWith('');
    });

    test('returns focus to the input so typing can continue', async () => {
      const user = userEvent.setup();
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="linus" />);

      await user.click(screen.getByRole('button', { name: 'Clear' }));
      expect(screen.getByLabelText('Search or add a channel')).toHaveFocus();
    });

    test('is hidden while the input is empty', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="" />);
      expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
    });

    test('is hidden while a channel lookup runs', () => {
      renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" url="@x" isAddingChannel />);
      expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
    });
  });

  test('calls onUrlChange as the user types', async () => {
    const user = userEvent.setup();
    const onUrlChange = jest.fn();
    renderWithProviders(<SubscriptionAddBar {...baseProps} mode="channels" onUrlChange={onUrlChange} />);

    await user.type(screen.getByLabelText('Search or add a channel'), 'a');
    expect(onUrlChange).toHaveBeenCalled();
  });
});
