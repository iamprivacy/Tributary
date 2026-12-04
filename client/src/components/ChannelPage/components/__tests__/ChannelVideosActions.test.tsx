import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import ChannelVideosActions, { ChannelVideosDownloadButton } from '../ChannelVideosActions';

type Props = React.ComponentProps<typeof ChannelVideosActions>;

describe('ChannelVideosActions', () => {
  const handlers = {
    onSelectPending: jest.fn(),
    onSelectDownloaded: jest.fn(),
    onLoadMore: jest.fn(),
    onDownloadAll: jest.fn(),
    onDownloadSelected: jest.fn(),
  };

  const renderActions = (props: Partial<Props> = {}) =>
    render(
      <ChannelVideosActions
        isMobile={false}
        isFetching={false}
        loadingMore={false}
        selectedCount={0}
        canSelectPending
        canSelectDownloaded
        {...handlers}
        {...props}
      />
    );

  beforeEach(() => jest.clearAllMocks());

  test('the Select menu picks every video not downloaded, or every downloaded one', async () => {
    renderActions();

    await userEvent.click(screen.getByRole('button', { name: /Select/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Every video not downloaded' }));
    expect(handlers.onSelectPending).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole('button', { name: /Select/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Every downloaded video' }));
    expect(handlers.onSelectDownloaded).toHaveBeenCalledTimes(1);
  });

  test('Select is off when there is nothing to pick', () => {
    renderActions({ canSelectPending: false, canSelectDownloaded: false });

    expect(screen.getByTestId('channel-select-menu-button')).toBeDisabled();
  });

  test('Download all downloads the tab until videos are ticked, then downloads those', async () => {
    const { rerender } = renderActions();
    await userEvent.click(screen.getByRole('button', { name: 'Download all' }));
    expect(handlers.onDownloadAll).toHaveBeenCalledTimes(1);

    rerender(<ChannelVideosActions isMobile={false} isFetching={false} loadingMore={false} selectedCount={3}
      canSelectPending canSelectDownloaded {...handlers} />);
    await userEvent.click(screen.getByRole('button', { name: 'Download 3' }));
    expect(handlers.onDownloadSelected).toHaveBeenCalledTimes(1);
    expect(handlers.onDownloadAll).toHaveBeenCalledTimes(1);
  });

  test('Load more and Download all wait while the tab is being fetched', () => {
    renderActions({ isFetching: true, loadingMore: true });

    expect(screen.getByTestId('channel-refresh-button')).toBeDisabled();
    expect(screen.getByTestId('channel-refresh-button')).toHaveTextContent('Loading...');
    expect(screen.getByTestId('channel-download-all-button')).toBeDisabled();
  });

  test('Load more asks for more videos', async () => {
    renderActions();

    await userEvent.click(screen.getByTestId('channel-refresh-button'));
    expect(handlers.onLoadMore).toHaveBeenCalledTimes(1);
  });

  test('on a phone the download button is left to its own row and Load more keeps its name', () => {
    renderActions({ isMobile: true });

    expect(screen.queryByTestId('channel-download-all-button')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
  });

  test('the full-width download button counts the ticked videos too', () => {
    render(<ChannelVideosDownloadButton fullWidth isFetching={false} selectedCount={2}
      onDownloadAll={jest.fn()} onDownloadSelected={jest.fn()} />);

    expect(screen.getByRole('button', { name: 'Download 2' })).toBeInTheDocument();
  });
});
