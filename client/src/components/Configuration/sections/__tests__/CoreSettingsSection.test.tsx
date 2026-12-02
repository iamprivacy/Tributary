import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { CoreSettingsSection } from '../CoreSettingsSection';
import { DEFAULT_CONFIG } from '../../../../config/configSchema';
import { PLEX_TV_SERIES_PRESET_PREFIX } from '../../../../utils/filenameTemplate/presets';
import type { ConfigState, DeploymentEnvironment, PlatformManagedState } from '../../types';

jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');
jest.mock('../components/CoreFoldersSection', () => ({ CoreFoldersSection: () => {
  const React = require('react');
  return React.createElement('section', { id: 'folders', 'aria-label': 'Folders' });
} }));
jest.mock('../../hooks/useFilenamePreview', () => ({
  useFilenamePreview: () => ({ run: jest.fn(), loading: false, error: null, data: null, isStale: () => false }),
}));

function renderCore({ config = {}, onConfigChange = jest.fn(), isPlatformManaged = {}, deploymentEnvironment = {}, route = '/settings/core' }: {
  config?: Partial<ConfigState>; onConfigChange?: jest.Mock; isPlatformManaged?: Partial<PlatformManagedState>;
  deploymentEnvironment?: Partial<DeploymentEnvironment>; route?: string;
} = {}) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <CoreSettingsSection
        config={{ ...DEFAULT_CONFIG, ...config }}
        onConfigChange={onConfigChange}
        isPlatformManaged={{ plexUrl: false, authEnabled: true, useTmpForDownloads: false, ytdlpUpdates: false, externalApiEnabled: false, ...isPlatformManaged }}
        deploymentEnvironment={{ isWsl: false, ...deploymentEnvironment }}
        token="token"
      />
    </MemoryRouter>
  );
}

const mockFlatCount = (data: { count: number; channelNames: string[] }) => axios.get.mockResolvedValue({ data });

describe('CoreSettingsSection', () => {
  test('renders the sections in order with their anchors', () => {
    renderCore();
    expect(screen.getAllByRole('region').map((region) => region.id).filter(Boolean)).toEqual(
      ['folders', 'downloads', 'media-server-files', 'naming', 'interface', 'advanced']
    );
  });

  test('the protect manual downloads switch saves its setting', async () => {
    const onConfigChange = jest.fn();
    renderCore({ onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Protect manual downloads' }));
    expect(onConfigChange).toHaveBeenCalledWith({ protectManualDownloads: true });
  });

  test('turns on keeping the download history (Tributary)', async () => {
    const onConfigChange = jest.fn();
    renderCore({ onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Keep download history after files are gone' }));
    expect(onConfigChange).toHaveBeenCalledWith({ keepDownloadHistory: true });
  });

  test('the flat structure switch only changes after confirming', async () => {
    mockFlatCount({ count: 2, channelNames: ['A', 'B'] });
    const onConfigChange = jest.fn();
    renderCore({ config: { fileNamingMode: 'youtarr' }, onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Flat file structure by default' }));
    expect(onConfigChange).not.toHaveBeenCalled();
    expect(await screen.findByText('2 tracked channels follow the global setting and will be affected.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onConfigChange).toHaveBeenCalledWith({ defaultSkipVideoFolder: true });
  });

  test('cancelling the flat structure confirm leaves the setting alone', async () => {
    mockFlatCount({ count: 0, channelNames: [] });
    const onConfigChange = jest.fn();
    renderCore({ config: { fileNamingMode: 'youtarr' }, onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Flat file structure by default' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onConfigChange).not.toHaveBeenCalled();
  });

  test('turning the flat structure off sends false after confirming', async () => {
    mockFlatCount({ count: 0, channelNames: [] });
    const onConfigChange = jest.fn();
    renderCore({ config: { fileNamingMode: 'youtarr', defaultSkipVideoFolder: true }, onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Flat file structure by default' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(onConfigChange).toHaveBeenCalledWith({ defaultSkipVideoFolder: false });
  });

  test('the file naming select shows the current mode and explains the Plex show layout', () => {
    renderCore({ config: { fileNamingMode: 'plexShow' } });
    expect(screen.getByRole('button', { name: 'File naming' })).toHaveTextContent('Plex TV show (recommended)');
    expect(screen.getByRole('button', { name: 'File naming' })).toHaveAccessibleDescription(/Each channel is a show, each upload year a season/);
  });

  test("choosing Youtarr's own saves the mode", async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { fileNamingMode: 'plexShow' }, onConfigChange });
    await userEvent.click(screen.getByRole('button', { name: 'File naming' }));
    await userEvent.click(await screen.findByRole('option', { name: "Youtarr's own" }));
    expect(onConfigChange).toHaveBeenCalledWith({ fileNamingMode: 'youtarr' });
  });

  test('the Plex show mode hides the flat structure and template rows', () => {
    renderCore({ config: { fileNamingMode: 'plexShow' } });
    expect(screen.queryByRole('checkbox', { name: 'Flat file structure by default' })).not.toBeInTheDocument();
    expect(screen.queryByText('Video filename template')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Channel name in embedded title' })).toBeInTheDocument();
  });

  test("Youtarr's own mode shows the flat structure and template rows", () => {
    renderCore({ config: { fileNamingMode: 'youtarr' } });
    expect(screen.getByRole('checkbox', { name: 'Flat file structure by default' })).toBeInTheDocument();
    expect(screen.getByText('Video filename template')).toBeInTheDocument();
  });

  test('the live recording inputs show the config and write their own keys', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { liveCheckMinutes: 2, liveMaxRecordings: 3 }, onConfigChange });
    const interval = screen.getByLabelText('Live check interval (minutes)');
    expect(interval).toHaveValue(2);
    expect(screen.getByLabelText('Recordings at the same time')).toHaveValue(3);
    await userEvent.type(interval, '0');
    expect(onConfigChange).toHaveBeenLastCalledWith({ liveCheckMinutes: 20 });
  });

  test('the clip switches show the config and write their own keys', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { livePreview: true, hardwareEncoding: false }, onConfigChange });
    const preview = screen.getByRole('checkbox', { name: 'Watch and clip streams while they record' });
    const hardware = screen.getByRole('checkbox', { name: 'Hardware encoding for exact cuts' });
    expect(preview).toBeChecked();
    expect(hardware).not.toBeChecked();
    expect(hardware).toHaveAccessibleDescription(/VA-API when \/dev\/dri is passed/);
    await userEvent.click(preview);
    expect(onConfigChange).toHaveBeenLastCalledWith({ livePreview: false });
    await userEvent.click(hardware);
    expect(onConfigChange).toHaveBeenLastCalledWith({ hardwareEncoding: true });
  });

  test('the shrink switch sits with the resolution, starts off and writes its own key', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { shrinkLargeDownloads: false }, onConfigChange });
    const shrink = screen.getByRole('checkbox', { name: 'Shrink downloads that come only in a larger size' });
    expect(shrink).not.toBeChecked();
    expect(shrink).toHaveAccessibleDescription(/Re-encodes after download to the resolution above/);
    await userEvent.click(shrink);
    expect(onConfigChange).toHaveBeenLastCalledWith({ shrinkLargeDownloads: true });
  });

  test('the default size when converting is picked from the resolutions and writes its own key', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { preferredResolution: '1080', convertDefaultResolution: '720' }, onConfigChange });
    const select = screen.getByRole('button', { name: 'Default size when converting a video' });
    expect(select).toHaveTextContent('720p');
    expect(select).toHaveAccessibleDescription(/Picked first in the Convert dialog/);
    await userEvent.click(select);
    await userEvent.click(await screen.findByRole('option', { name: '480p' }));
    expect(onConfigChange).toHaveBeenLastCalledWith({ convertDefaultResolution: '480' });
  });

  test('a media server file switch writes its own config key', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { writeVideoNfoFiles: false }, onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Video .nfo files' }));
    expect(onConfigChange).toHaveBeenCalledWith({ writeVideoNfoFiles: true });
  });

  test('explains the Jellyfin, Kodi and Emby library setup', () => {
    renderCore();
    expect(screen.getByText(/do not enable the Nfo saver/)).toBeInTheDocument();
  });

  test('turning off the channel name in the embedded title writes its config key', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { prefixChannelNameInTitle: true }, onConfigChange });
    await userEvent.click(screen.getByRole('checkbox', { name: 'Channel name in embedded title' }));
    expect(onConfigChange).toHaveBeenCalledWith({ prefixChannelNameInTitle: false });
  });

  test('the Plex TV Series template suggests turning off the channel name prefix while it is on', () => {
    renderCore({ config: { fileNamingMode: 'youtarr', videoFilenamePrefix: PLEX_TV_SERIES_PRESET_PREFIX, prefixChannelNameInTitle: true } });
    expect(screen.getByTestId('tv-series-channel-prefix-tip')).toBeInTheDocument();
  });

  test('the automatic downloads row links to its schedule', () => {
    renderCore({ config: { channelAutoDownload: false } });
    expect(screen.getByRole('link', { name: 'Edit schedule' })).toHaveAttribute('href', '/settings/scheduling#channelDownloadFrequency');
    expect(screen.getByText('The schedule is idle until you turn this on.')).toBeInTheDocument();
  });

  test('4K shows the VP9/AV1 resolution warning', () => {
    renderCore({ config: { preferredResolution: '2160' } });
    expect(screen.getByText(/1440p and 4K come as VP9 or AV1/)).toBeInTheDocument();
  });

  test('1080p shows no resolution warning', () => {
    renderCore({ config: { preferredResolution: '1080' } });
    expect(screen.queryByText(/1440p and 4K come as VP9 or AV1/)).not.toBeInTheDocument();
  });

  test('the codec info note is always shown', () => {
    renderCore();
    expect(screen.getByText(/H\.264 direct-plays on the most devices/)).toBeInTheDocument();
  });

  test('selects are described by their row description', () => {
    renderCore();
    expect(screen.getByRole('button', { name: 'Preferred resolution' }))
      .toHaveAccessibleDescription('Tributary takes the closest resolution YouTube has.');
  });

  test('the videos per channel tab select stores a number', async () => {
    const onConfigChange = jest.fn();
    renderCore({ config: { channelFilesToDownload: 3 }, onConfigChange });
    await userEvent.click(screen.getByRole('button', { name: 'Videos per channel tab and playlist' }));
    await userEvent.click(await screen.findByRole('option', { name: '7 videos' }));
    expect(onConfigChange).toHaveBeenCalledWith({ channelFilesToDownload: 7 });
  });

  test('subtitle languages nest under the switch', () => {
    renderCore({ config: { subtitlesEnabled: true } });
    expect(screen.getByText('Videos without subtitles in these languages still download.')).toBeInTheDocument();
  });

  test('subtitle languages are hidden while subtitles are off', () => {
    renderCore({ config: { subtitlesEnabled: false } });
    expect(screen.queryByText('Videos without subtitles in these languages still download.')).not.toBeInTheDocument();
  });

  test('the temp directory switch is disabled and badged when platform managed', () => {
    renderCore({ isPlatformManaged: { useTmpForDownloads: true }, deploymentEnvironment: { platform: 'elfhosted' } });
    expect(screen.getByRole('checkbox', { name: 'External temp directory' })).toBeDisabled();
    expect(screen.getByText('Managed by Elfhosted')).toBeInTheDocument();
  });

  test('scrolls to the section named in the URL hash', () => {
    // jest.setup.ts stubs scrollIntoView on HTMLElement.prototype, which shadows Element.prototype
    const scrollIntoView = jest.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => {});
    try {
      renderCore({ route: '/settings/core#naming' });
      expect(scrollIntoView.mock.instances[0]).toBe(screen.getByRole('region', { name: 'Naming' }));
    } finally {
      scrollIntoView.mockRestore();
    }
  });
});
