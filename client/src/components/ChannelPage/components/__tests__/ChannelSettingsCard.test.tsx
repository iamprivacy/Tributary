import React from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import ChannelSettingsCard from '../ChannelSettingsCard';
import { renderWithProviders } from '../../../../test-utils';
import { DEFAULT_CONFIG } from '../../../../config/configSchema';

jest.mock('axios', () => ({
  get: jest.fn(),
  put: jest.fn(),
  isAxiosError: jest.fn(),
}));
jest.mock('../../../../hooks/useConfig', () => ({
  useConfig: () => ({ config: { ...DEFAULT_CONFIG, preferredResolution: '1080' }, loading: false, refetch: jest.fn() }),
}));
jest.mock('../../../../hooks/useSubfolders', () => ({
  useSubfolders: () => ({ subfolders: ['__Archive'], createSubfolder: jest.fn() }),
}));
// Wide enough for the list of groups beside the settings
jest.mock('../../../../hooks/useContainerWidth', () => ({
  useContainerWidth: () => [jest.fn(), 1000],
}));
jest.mock('../../../shared/SubfolderAutocomplete', () => ({
  SubfolderAutocomplete: (props: { onChange: (value: string) => void }) => {
    const React = require('react');
    return React.createElement('button', { type: 'button', onClick: () => props.onChange('Archive') }, 'Pick Archive');
  },
}));
jest.mock('../TabsEditor', () => ({
  __esModule: true,
  default: (props: { onHiddenTabsChange: (hidden: string[]) => void }) => {
    const React = require('react');
    return React.createElement('button', { type: 'button', onClick: () => props.onHiddenTabsChange(['shorts']) }, 'Hide Shorts');
  },
}));

const axios = require('axios');

const stored = {
  video_quality: null, sub_folder: null, hidden_tabs: [], detected_tabs: ['videos', 'shorts'],
  auto_removal_protected: false, auto_removal_keep_recent_count: 5,
};

function renderCard(props: Partial<React.ComponentProps<typeof ChannelSettingsCard>> = {}) {
  const onSaved = jest.fn();
  renderWithProviders(
    <ChannelSettingsCard
      channelId="UC1"
      token="token-1"
      platform="youtube"
      autoDownloadTabs="video,short"
      autoDownloadControls={<span>Toggles</span>}
      onSaved={onSaved}
      {...props}
    />
  );
  return { onSaved };
}

async function openCard(props: Partial<React.ComponentProps<typeof ChannelSettingsCard>> = {}) {
  const view = renderCard(props);
  await userEvent.click(await screen.findByRole('button', { name: /All settings/ }));
  await screen.findByRole('tab', { name: /Downloading/ });
  return view;
}

async function openCardWithRerender() {
  const onSaved = jest.fn();
  const base = {
    channelId: 'UC1', token: 'token-1', platform: 'youtube', autoDownloadTabs: 'video,short',
    autoDownloadControls: <span>Toggles</span>, onSaved,
  };
  const view = renderWithProviders(<ChannelSettingsCard {...base} />);
  await userEvent.click(await screen.findByRole('button', { name: /All settings/ }));
  await screen.findByRole('tab', { name: /Downloading/ });
  const rerenderCard = (props: Partial<React.ComponentProps<typeof ChannelSettingsCard>>) =>
    view.rerender(<ChannelSettingsCard {...base} {...props} />);
  return { onSaved, rerenderCard };
}

const lastBody = () => axios.put.mock.calls[axios.put.mock.calls.length - 1][1];

beforeEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  axios.get.mockImplementation((url: string) =>
    Promise.resolve({ data: url === '/api/creators' ? [{ name: 'Jo' }] : stored }));
  axios.put.mockImplementation((_url: string, body: Record<string, unknown>) =>
    Promise.resolve({ data: { settings: { ...stored, ...body } } }));
  axios.isAxiosError.mockReturnValue(false);
});

describe('ChannelSettingsCard', () => {
  test('starts folded, with the auto-download toggles and a summary of the rest', async () => {
    renderCard();

    expect(screen.getByText('Toggles')).toBeInTheDocument();
    expect(await screen.findByTestId('channel-settings-summary')).toHaveTextContent(
      '1080p, saved to the default folder, no filters, no rating override, can be auto-removed'
    );
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  });

  test('All settings opens the groups and is remembered', async () => {
    await openCard();

    expect(screen.getAllByRole('tab')).toHaveLength(5);
    ['Downloading', 'Files and Plex', 'Filters', 'Ratings, tags and removal', 'Tabs'].forEach((group) => {
      expect(screen.getByRole('tab', { name: new RegExp(`^${group}`) })).toBeInTheDocument();
    });
    expect(window.localStorage.getItem('tributary.channelSettingsOpen')).toBe('1');
  });

  test('a switch saves on its own and offers Undo', async () => {
    const { onSaved } = await openCard();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Members-only videos' }));

    await waitFor(() => expect(axios.put).toHaveBeenCalledWith('/api/channels/UC1/settings',
      { download_members_only: true }, expect.anything()));
    expect(await screen.findByText('Members-only videos on')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ download_members_only: true }));
  });

  test('the broadcast choice appears only while live recording is on', async () => {
    await openCard();
    expect(screen.queryByText('When the broadcast is posted')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox', { name: 'Record live streams' }));

    expect(await screen.findByText('When the broadcast is posted')).toBeInTheDocument();
  });

  test('length saves in seconds when the field is left', async () => {
    await openCard();
    await userEvent.click(screen.getByRole('tab', { name: /Filters/ }));

    await userEvent.type(screen.getByPlaceholderText('Min'), '5');
    expect(axios.put).not.toHaveBeenCalled();
    await userEvent.tab();

    await waitFor(() => expect(lastBody()).toEqual({ min_duration: 300 }));
  });

  test('Escape puts a field back without saving', async () => {
    await openCard();
    await userEvent.click(screen.getByRole('tab', { name: /Ratings, tags and removal/ }));
    const tags = screen.getByPlaceholderText('news|documentary');

    await userEvent.type(tags, 'news{Escape}');
    await userEvent.tab();

    expect(tags).toHaveValue('');
    expect(axios.put).not.toHaveBeenCalled();
  });

  test('protecting the channel clears the keep-newest count in the same save', async () => {
    await openCard();
    await userEvent.click(screen.getByRole('tab', { name: /Ratings, tags and removal/ }));

    await userEvent.click(screen.getByRole('checkbox', { name: 'Protect from auto-removal' }));

    await waitFor(() => expect(lastBody()).toEqual({ auto_removal_protected: true, auto_removal_keep_recent_count: null }));
    expect(screen.getByPlaceholderText('No limit')).toBeDisabled();
  });

  test('a new folder saves at once', async () => {
    await openCard();
    await userEvent.click(screen.getByRole('tab', { name: /Files and Plex/ }));

    await userEvent.click(screen.getByRole('button', { name: 'Pick Archive' }));

    await waitFor(() => expect(lastBody()).toEqual({ sub_folder: 'Archive' }));
  });

  test('hiding a tab stops it downloading on its own too', async () => {
    await openCard();
    await userEvent.click(screen.getByRole('tab', { name: /^Tabs/ }));

    await userEvent.click(screen.getByRole('button', { name: 'Hide Shorts' }));

    await waitFor(() => expect(lastBody()).toEqual({ hidden_tabs: ['shorts'], auto_download_enabled_tabs: 'video' }));
  });

  test('Undo after hiding a tab brings back the auto-downloads the switches last saved', async () => {
    const { rerenderCard } = await openCardWithRerender();
    // A switch elsewhere on the page turned live auto-downloads on
    rerenderCard({ autoDownloadTabs: 'video,short,livestream' });
    await userEvent.click(screen.getByRole('tab', { name: /^Tabs/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Hide Shorts' }));
    await waitFor(() => expect(lastBody()).toEqual({ hidden_tabs: ['shorts'], auto_download_enabled_tabs: 'video,livestream' }));

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(lastBody()).toEqual({ hidden_tabs: [], auto_download_enabled_tabs: 'video,short,livestream' }));
  });

  test('a Twitch channel has clips but no members-only videos or tabs to manage', async () => {
    await openCard({ platform: 'twitch' });
    const panel = screen.getByRole('tabpanel');

    expect(within(panel).getByRole('checkbox', { name: 'Include clips' })).toBeInTheDocument();
    expect(within(panel).queryByRole('checkbox', { name: 'Members-only videos' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /^Tabs/ })).not.toBeInTheDocument();
  });
});
