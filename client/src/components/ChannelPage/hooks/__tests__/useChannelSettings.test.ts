import { renderHook, waitFor, act } from '@testing-library/react';
import { useChannelSettings } from '../useChannelSettings';

jest.mock('axios', () => ({
  get: jest.fn(),
  put: jest.fn(),
  isAxiosError: jest.fn(),
}));

const axios = require('axios');

const stored = { video_quality: '1080', sub_folder: 'Old', hidden_tabs: [], detected_tabs: ['videos', 'shorts'] };
const reply = (settings: Record<string, unknown>) => ({ data: { settings: { ...stored, ...settings } } });
const axiosError = (status: number, error?: string) => ({ isAxiosError: true, response: { status, data: { error } } });

function renderSettings(channelId = 'UC1') {
  const onSaved = jest.fn();
  const view = renderHook(({ id }: { id: string }) => useChannelSettings({ channelId: id, token: 'token-1', onSaved }), {
    initialProps: { id: channelId },
  });
  return { ...view, onSaved };
}

async function loaded() {
  const view = renderSettings();
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}

beforeEach(() => {
  jest.clearAllMocks();
  axios.get.mockResolvedValue({ data: stored });
  axios.isAxiosError.mockImplementation((err: { isAxiosError?: boolean }) => Boolean(err?.isAxiosError));
});

describe('useChannelSettings', () => {
  test('loads the channel settings and its detected tabs', async () => {
    const { result } = await loaded();

    expect(axios.get).toHaveBeenCalledWith('/api/channels/UC1/settings', { headers: { 'x-access-token': 'token-1' } });
    expect(result.current.settings.video_quality).toBe('1080');
    expect(result.current.settings.sub_folder).toBe('Old');
    expect(result.current.detectedTabs).toEqual(['videos', 'shorts']);
  });

  test('says so when the settings cannot be loaded', async () => {
    axios.get.mockRejectedValue(new Error('down'));
    const { result } = renderSettings();

    await waitFor(() => expect(result.current.loadError).toBe("Couldn't load this channel's settings"));
  });

  test('a change sends only that setting, shows at once, and tells the page', async () => {
    axios.put.mockResolvedValue(reply({ video_quality: '720', available_tabs: ['videos'], creator_id: null }));
    const { result, onSaved } = await loaded();

    await act(async () => { await result.current.save({ video_quality: '720' }, 'Quality saved'); });

    expect(axios.put).toHaveBeenCalledWith('/api/channels/UC1/settings', { video_quality: '720' },
      { headers: { 'x-access-token': 'token-1' } });
    expect(result.current.settings.video_quality).toBe('720');
    expect(result.current.notice).toEqual({ message: 'Quality saved', severity: 'success', undo: { video_quality: '1080' } });
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ video_quality: '720', availableTabs: ['videos'] }));
  });

  test('Undo saves the earlier value back and offers no Undo of its own', async () => {
    axios.put.mockResolvedValueOnce(reply({ video_quality: '720' })).mockResolvedValueOnce(reply({ video_quality: '1080' }));
    const { result } = await loaded();
    await act(async () => { await result.current.save({ video_quality: '720' }, 'Quality saved'); });

    await act(async () => { await result.current.undo(); });

    expect(axios.put).toHaveBeenLastCalledWith('/api/channels/UC1/settings', { video_quality: '1080' }, expect.anything());
    expect(result.current.settings.video_quality).toBe('1080');
    expect(result.current.notice).toEqual({ message: 'Change undone', severity: 'success', undo: undefined });
  });

  test('a failed save puts the old value back and gives the server reason', async () => {
    axios.put.mockRejectedValue(axiosError(400, 'Invalid creator: must be a name or null'));
    const { result } = await loaded();

    await act(async () => { await result.current.save({ creator: 'x' }, 'Creator saved'); });

    expect(result.current.settings.creator).toBe('');
    expect(result.current.notice).toEqual({ message: 'Not saved: Invalid creator: must be a name or null', severity: 'error' });
  });

  test('a folder change refused during downloads says to wait', async () => {
    axios.put.mockRejectedValue(axiosError(409));
    const { result } = await loaded();

    await act(async () => { await result.current.save({ sub_folder: 'New' }, 'Folder saved'); });

    expect(result.current.settings.sub_folder).toBe('Old');
    expect(result.current.notice?.message).toMatch(/can't change while this channel is downloading/);
  });

  test('sends a blank creator as none', async () => {
    axios.put.mockResolvedValue(reply({}));
    const { result } = await loaded();

    await act(async () => { await result.current.save({ creator: '   ' }, 'Creator saved'); });

    expect(axios.put).toHaveBeenCalledWith(expect.any(String), { creator: null }, expect.anything());
  });

  test('changes made quickly are saved one after another, in order', async () => {
    let finishFirst: (value: unknown) => void = () => {};
    axios.put
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockResolvedValueOnce(reply({ video_quality: '720', audio_format: 'mp3_only' }));
    const { result } = await loaded();

    let second: Promise<void> = Promise.resolve();
    act(() => {
      void result.current.save({ video_quality: '720' }, 'Quality saved');
      second = result.current.save({ audio_format: 'mp3_only' }, 'Audio saved');
    });
    await waitFor(() => expect(axios.put).toHaveBeenCalledTimes(1));

    await act(async () => {
      finishFirst(reply({ video_quality: '720' }));
      await second;
    });

    expect(axios.put).toHaveBeenCalledTimes(2);
    expect(axios.put.mock.calls[1][1]).toEqual({ audio_format: 'mp3_only' });
    expect(result.current.settings.audio_format).toBe('mp3_only');
    expect(result.current.saving).toBe(false);
  });

  test('drops a save that finishes after moving to another channel', async () => {
    let finish: (value: unknown) => void = () => {};
    axios.put.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const { result, rerender, onSaved } = await loaded();

    let pending: Promise<void> = Promise.resolve();
    act(() => { pending = result.current.save({ video_quality: '720' }, 'Quality saved'); });
    await waitFor(() => expect(axios.put).toHaveBeenCalledTimes(1));
    rerender({ id: 'UC2' });
    await act(async () => {
      finish(reply({ video_quality: '720' }));
      await pending;
    });

    expect(onSaved).not.toHaveBeenCalled();
  });
});
