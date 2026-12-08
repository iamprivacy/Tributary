import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios from 'axios';
import { VideoModalData } from '../../types';

jest.mock('axios');
const mockedAxios = axios as jest.Mocked<typeof axios>;

jest.mock('../../../../../lib/icons', () => {
  const React = require('react');

  const createIcon = (testId: string) => function MockIcon() {
    return React.createElement('span', { 'data-testid': testId });
  };

  return {
    __esModule: true,
    Play: createIcon('PlayArrowIcon'),
    CloudOff: createIcon('CloudOffIcon'),
    Download: createIcon('DownloadIcon'),
    Block: createIcon('BlockIcon'),
    Info: createIcon('InfoOutlinedIcon'),
    Close: createIcon('CloseIcon'),
    WarningAmber: createIcon('WarningAmberIcon'),
    Lock: createIcon('LockIcon'),
    Trash2: createIcon('Trash2Icon'),
    ExternalLink: createIcon('ExternalLinkIcon'),
  };
});

import VideoPlayer from '../VideoPlayer';

const downloadedVideo: VideoModalData = {
  youtubeId: 'abc123',
  title: 'Test Video',
  channelName: 'Test Channel',
  thumbnailUrl: 'https://example.com/thumb.jpg',
  duration: 300,
  publishedAt: '2024-06-01',
  addedAt: '2024-06-02',
  mediaType: 'video',
  status: 'downloaded',
  isDownloaded: true,
  filePath: '/videos/test.mp4',
  fileSize: 5242880,
  audioFilePath: null,
  audioFileSize: null,
  isProtected: false,
  isIgnored: false,
  normalizedRating: null,
  ratingSource: null,
  databaseId: 1,
  channelId: 'UC_test',
};

function renderPlayer(
  videoOverride?: Partial<VideoModalData>,
  propsOverride?: { token?: string | null; isMobile?: boolean; membersAccessCheck?: { onCheck: () => void; loading: boolean; error: string | null } }
) {
  const video = videoOverride
    ? { ...downloadedVideo, ...videoOverride }
    : downloadedVideo;

  const defaultProps = {
    video,
    token: 'my-test-token',
    onDownloadClick: jest.fn(),
    isMobile: false,
    ...propsOverride,
  };

  return {
    ...render(
        <VideoPlayer {...defaultProps} />
    ),
    onDownloadClick: defaultProps.onDownloadClick,
  };
}

describe('VideoPlayer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedAxios.get.mockResolvedValue({ data: { failure: null } });
  });

  test('renders thumbnail with play overlay for a downloaded video', () => {
    renderPlayer();

    expect(screen.getByRole('img', { name: 'Test Video' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Play video' })).toBeInTheDocument();
  });

  test('renders "not downloaded" state with download button', () => {
    renderPlayer({
      status: 'never_downloaded',
      isDownloaded: false,
      filePath: null,
      fileSize: null,
    });

    expect(screen.getByRole('button', { name: /download video/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play video' })).not.toBeInTheDocument();
  });

  // Tributary: watching a video before it is downloaded
  describe('watching a video that is not downloaded', () => {
    // jsdom has no media playback; the player calls these as it lets go of an old stream.
    // Kept for the whole group, since the automatic unmount after each test calls them too.
    let load: jest.SpyInstance;
    let pause: jest.SpyInstance;
    beforeAll(() => {
      load = jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
      pause = jest.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    });
    beforeEach(() => {
      load.mockClear();
      pause.mockClear();
    });
    afterAll(() => {
      load.mockRestore();
      pause.mockRestore();
    });

    const notDownloaded = { status: 'never_downloaded' as const, isDownloaded: false, filePath: null, fileSize: null };

    beforeEach(() => {
      window.localStorage.clear();
    });

    test('offers watching beside downloading', () => {
      renderPlayer(notDownloaded);
      expect(screen.getByRole('button', { name: 'Watch video' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /download video/i })).toBeInTheDocument();
    });

    test('also offers it on a video whose file is gone, and on an ignored one', () => {
      const { unmount } = renderPlayer({ ...notDownloaded, status: 'deleted' });
      expect(screen.getByRole('button', { name: 'Watch video' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Re-download video' })).toBeInTheDocument();
      unmount();
      renderPlayer({ ...notDownloaded, status: 'ignored' });
      expect(screen.getByRole('button', { name: 'Watch video' })).toBeInTheDocument();
    });

    test('does not offer it on a members-only video, or without a sign-in', () => {
      const { unmount } = renderPlayer({ ...notDownloaded, status: 'members_only' });
      expect(screen.queryByRole('button', { name: 'Watch video' })).not.toBeInTheDocument();
      unmount();
      renderPlayer(notDownloaded, { token: null });
      expect(screen.queryByRole('button', { name: 'Watch video' })).not.toBeInTheDocument();
    });

    test('a downloaded video plays its file and offers no streaming', () => {
      renderPlayer();
      expect(screen.queryByRole('button', { name: 'Watch video' })).not.toBeInTheDocument();
    });

    test('watching opens the stream at the default quality and shows it once it plays', async () => {
      const user = userEvent.setup();
      renderPlayer(notDownloaded);

      await user.click(screen.getByRole('button', { name: 'Watch video' }));

      const videoEl = screen.getByTestId('watch-stream-element');
      expect(videoEl).toHaveAttribute('src', '/api/videos/abc123/watch?token=my-test-token&height=720');
      expect(screen.getByRole('status')).toHaveTextContent('Loading stream');
      expect(screen.getByRole('img', { name: 'Test Video' })).toBeInTheDocument();

      fireEvent.playing(videoEl);

      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
      expect(screen.queryByRole('img', { name: 'Test Video' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Stop playback' })).toBeInTheDocument();
    });

    test('picking a quality restarts the stream at it and is remembered', async () => {
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));

      await user.selectOptions(screen.getByRole('combobox', { name: 'Stream quality' }), '1080');

      expect(screen.getByTestId('watch-stream-element')).toHaveAttribute('src', expect.stringContaining('height=1080'));
      expect(window.localStorage.getItem('tributary:watchHeight')).toBe('1080');
    });

    test('an old stream is let go when the quality changes or playback stops', async () => {
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));
      const first = screen.getByTestId('watch-stream-element');

      await user.selectOptions(screen.getByRole('combobox', { name: 'Stream quality' }), '1080');
      expect(first).not.toHaveAttribute('src');
      expect(load).toHaveBeenCalledTimes(1);

      const second = screen.getByTestId('watch-stream-element');
      await user.click(screen.getByRole('button', { name: 'Stop playback' }));
      expect(second).not.toHaveAttribute('src');
      expect(load).toHaveBeenCalledTimes(2);
      expect(pause).toHaveBeenCalledTimes(2);
    });

    test('starts at the remembered quality', async () => {
      window.localStorage.setItem('tributary:watchHeight', '480');
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));
      expect(screen.getByTestId('watch-stream-element')).toHaveAttribute('src', expect.stringContaining('height=480'));
    });

    test('a stream that fails shows the fallback with a way to try again', async () => {
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));

      fireEvent.error(screen.getByTestId('watch-stream-element'));

      expect(await screen.findByText('Unable to stream video')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open in YouTube' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(screen.getByTestId('watch-stream-element')).toBeInTheDocument();
    });

    test('a stream that fails shows the server\'s reason once it answers', async () => {
      mockedAxios.get.mockResolvedValue({ data: { failure: { message: 'YouTube is refusing requests from this server.', code: 'COOKIES_REQUIRED' } } });
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));

      fireEvent.error(screen.getByTestId('watch-stream-element'));

      expect(await screen.findByText('YouTube is refusing requests from this server.')).toBeInTheDocument();
      expect(screen.getByText('Unable to stream video')).toBeInTheDocument();
      expect(mockedAxios.get).toHaveBeenCalledWith(
        '/api/videos/abc123/watch-failure',
        expect.objectContaining({ params: { height: 720 }, headers: { 'x-access-token': 'my-test-token' } })
      );

      await user.click(screen.getByRole('button', { name: 'Try again' }));
      expect(screen.queryByText('YouTube is refusing requests from this server.')).not.toBeInTheDocument();
    });

    test('a stream that fails keeps the plain message when the server has no reason', async () => {
      mockedAxios.get.mockRejectedValue(new Error('network'));
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));

      fireEvent.error(screen.getByTestId('watch-stream-element'));

      expect(await screen.findByText('Unable to stream video')).toBeInTheDocument();
      await waitFor(() => expect(mockedAxios.get).toHaveBeenCalled());
      expect(screen.queryByTestId('stream-failure-reason')).not.toBeInTheDocument();
    });

    test('the failure offers trying again and the site as two buttons side by side', async () => {
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));
      fireEvent.error(screen.getByTestId('watch-stream-element'));

      const tryAgain = await screen.findByRole('button', { name: 'Try again' });
      const open = screen.getByRole('link', { name: 'Open in YouTube' });
      expect(open).toHaveAttribute('data-btn');
      expect(open).toHaveAttribute('target', '_blank');
      // Try again first, then the site
      expect(tryAgain.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.getByText('Unable to stream video').style.textShadow).not.toBe('');
    });

    test('stopping returns to the buttons', async () => {
      const user = userEvent.setup();
      renderPlayer(notDownloaded);
      await user.click(screen.getByRole('button', { name: 'Watch video' }));
      await user.click(screen.getByRole('button', { name: 'Stop playback' }));
      expect(screen.queryByTestId('watch-stream-element')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Watch video' })).toBeInTheDocument();
    });
  });

  test('renders "ignored" state with block icon and label', () => {
    renderPlayer({
      status: 'ignored',
      isDownloaded: false,
      isIgnored: true,
      filePath: null,
      fileSize: null,
    });

    expect(screen.getByText('Ignored')).toBeInTheDocument();
    expect(screen.getByTestId('BlockIcon')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play video' })).not.toBeInTheDocument();
  });

  test('renders "missing file" state with warning and re-download button', () => {
    renderPlayer({
      status: 'missing',
      isDownloaded: true,
    });

    expect(screen.getByText('File Missing')).toBeInTheDocument();
    expect(screen.getByTestId('WarningAmberIcon')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /re-download video/i })).toBeInTheDocument();
  });

  test('renders "deleted file" state with a re-download button and no player', () => {
    renderPlayer({
      status: 'deleted',
      isDownloaded: true,
    });

    expect(screen.getByText('File Deleted')).toBeInTheDocument();
    expect(screen.queryByText('File Missing')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /re-download video/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play video' })).not.toBeInTheDocument();
  });

  // The label sits on an arbitrary thumbnail, so it must be white with a shadow,
  // never the page's text color.
  test('labels a removed file in white so it reads on any thumbnail', () => {
    renderPlayer({ status: 'deleted', isDownloaded: true });
    expect(screen.getByText('File Deleted')).toHaveStyle({ color: 'rgb(255, 255, 255)' });
  });

  test('uses a smaller re-download button on phones, leaving room for the label', () => {
    renderPlayer({ status: 'deleted', isDownloaded: true }, { isMobile: true });
    expect(screen.getByRole('button', { name: /re-download video/i })).toHaveStyle({ width: '56px', height: '56px' });
  });

  test('renders "members only" state with lock icon and no download button', () => {
    renderPlayer({
      status: 'members_only',
      isDownloaded: false,
      filePath: null,
      fileSize: null,
    });

    expect(screen.getByText('Members Only')).toBeInTheDocument();
    expect(screen.getByTestId('LockIcon')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /download video/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play video' })).not.toBeInTheDocument();
  });

  test('asks for member cookies when none are configured', () => {
    renderPlayer({ status: 'members_only', isDownloaded: false, filePath: null, membersAccess: 'no_cookies' });

    expect(screen.getByText(/Add cookies from a member account/)).toBeInTheDocument();
  });

  test.each(['denied', 'no_cookies'] as const)('offers a new check when access is %s', async (membersAccess) => {
    const user = userEvent.setup();
    const onCheck = jest.fn();
    renderPlayer(
      { status: 'members_only', isDownloaded: false, filePath: null, membersAccess },
      { membersAccessCheck: { onCheck, loading: false, error: null } }
    );

    await user.click(screen.getByRole('button', { name: 'Check again' }));

    expect(onCheck).toHaveBeenCalledTimes(1);
  });

  test('offers a check for a members-only video whose answer is out of date', async () => {
    const user = userEvent.setup();
    const onCheck = jest.fn();
    renderPlayer(
      { status: 'never_downloaded', isDownloaded: false, filePath: null, membersAccess: 'unchecked' },
      { membersAccessCheck: { onCheck, loading: false, error: null } }
    );

    await user.click(screen.getByRole('button', { name: 'Check access' }));

    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Download video' })).toBeInTheDocument();
  });

  test('offers no check for a video the cookies can open', () => {
    renderPlayer(
      { status: 'never_downloaded', isDownloaded: false, filePath: null, membersAccess: 'confirmed' },
      { membersAccessCheck: { onCheck: jest.fn(), loading: false, error: null } }
    );

    expect(screen.queryByRole('button', { name: 'Check access' })).not.toBeInTheDocument();
  });

  test('shows why a check failed', () => {
    renderPlayer(
      { status: 'members_only', isDownloaded: false, filePath: null, membersAccess: 'denied' },
      { membersAccessCheck: { onCheck: jest.fn(), loading: false, error: 'Too many checks. Wait a minute and try again.' } }
    );

    expect(screen.getByRole('alert')).toHaveTextContent('Too many checks');
  });

  test('clicking play enters playback mode with correct stream URL', async () => {
    const user = userEvent.setup();
    renderPlayer();

    await user.click(screen.getByRole('button', { name: 'Play video' }));

    // Playback mode: stop button visible, play button and thumbnail gone
    expect(screen.getByRole('button', { name: 'Stop playback' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Play video' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Test Video' })).not.toBeInTheDocument();

    // Verify the stream URL includes the video ID and properly encoded token
    const videoEl = screen.getByTestId('video-stream-element');
    expect(videoEl).toHaveAttribute(
      'src',
      '/api/videos/abc123/stream?token=my-test-token'
    );
  });

  test('stream error shows fallback UI with YouTube link', async () => {
    const user = userEvent.setup();
    renderPlayer();

    // Start playback
    await user.click(screen.getByRole('button', { name: 'Play video' }));

    // Trigger error on the video element via its data-testid
    const videoEl = screen.getByTestId('video-stream-element');
    fireEvent.error(videoEl);

    // Error fallback should appear
    await waitFor(() => {
      expect(screen.getByText('Unable to stream video')).toBeInTheDocument();
    });

    const youtubeLink = screen.getByRole('link', { name: 'Open in YouTube' });
    expect(youtubeLink).toHaveAttribute(
      'href',
      'https://www.youtube.com/watch?v=abc123'
    );
  });

  test('stream error links another platform\'s video to its own page', async () => {
    const user = userEvent.setup();
    renderPlayer({ url: 'https://rumble.com/v6abc-test.html', platform: 'rumble' });

    await user.click(screen.getByRole('button', { name: 'Play video' }));
    fireEvent.error(screen.getByTestId('video-stream-element'));

    expect(await screen.findByRole('link', { name: 'Open in Rumble' })).toHaveAttribute(
      'href',
      'https://rumble.com/v6abc-test.html'
    );
  });

  describe('MP3-only playback', () => {
    const mp3OnlyOverride: Partial<VideoModalData> = {
      filePath: null,
      fileSize: null,
      audioFilePath: '/audio/test.mp3',
      audioFileSize: 1048576,
    };

    test('shows play button labeled "Play audio" when only an audio file exists', () => {
      renderPlayer(mp3OnlyOverride);

      expect(screen.getByRole('button', { name: 'Play audio' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Play video' })).not.toBeInTheDocument();
    });

    test('clicking play streams audio with type=audio and keeps thumbnail visible', async () => {
      const user = userEvent.setup();
      renderPlayer(mp3OnlyOverride);

      await user.click(screen.getByRole('button', { name: 'Play audio' }));

      const audioEl = screen.getByTestId('audio-stream-element');
      expect(audioEl).toHaveAttribute(
        'src',
        '/api/videos/abc123/stream?token=my-test-token&type=audio'
      );
      expect(screen.getByRole('img', { name: 'Test Video' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Stop playback' })).toBeInTheDocument();
      expect(screen.queryByTestId('video-stream-element')).not.toBeInTheDocument();
    });

    test('audio stream error shows fallback UI with YouTube link', async () => {
      const user = userEvent.setup();
      renderPlayer(mp3OnlyOverride);

      await user.click(screen.getByRole('button', { name: 'Play audio' }));
      fireEvent.error(screen.getByTestId('audio-stream-element'));

      await waitFor(() => {
        expect(screen.getByText('Unable to stream audio')).toBeInTheDocument();
      });
      expect(screen.getByRole('link', { name: 'Open in YouTube' })).toHaveAttribute(
        'href',
        'https://www.youtube.com/watch?v=abc123'
      );
    });

    test('plays the video stream when both video and audio files exist', async () => {
      const user = userEvent.setup();
      renderPlayer({ audioFilePath: '/audio/test.mp3', audioFileSize: 1048576 });

      await user.click(screen.getByRole('button', { name: 'Play video' }));

      expect(screen.getByTestId('video-stream-element')).toHaveAttribute(
        'src',
        '/api/videos/abc123/stream?token=my-test-token'
      );
      expect(screen.queryByTestId('audio-stream-element')).not.toBeInTheDocument();
    });
  });

  test('state resets when video.youtubeId changes', async () => {
    const user = userEvent.setup();

    const { rerender } = render(
      <VideoPlayer
          video={downloadedVideo}
          token="my-test-token"
          onDownloadClick={jest.fn()}
          isMobile={false}
        />
    );

    // Start playback
    await user.click(screen.getByRole('button', { name: 'Play video' }));
    expect(screen.getByRole('button', { name: 'Stop playback' })).toBeInTheDocument();

    // Rerender with a different youtubeId
    const newVideo: VideoModalData = {
      ...downloadedVideo,
      youtubeId: 'xyz789',
      title: 'Different Video',
    };

    rerender(
      <VideoPlayer
          video={newVideo}
          token="my-test-token"
          onDownloadClick={jest.fn()}
          isMobile={false}
        />
    );

    // useEffect resets playbackStarted and streamError, so thumbnail + play button return
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Play video' })).toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Stop playback' })).not.toBeInTheDocument();
  });
});
