// A channel's own settings, as /api/channels/:id/settings reads and writes them.

export const M3U_SORT_ORDERS = ['oldest_first', 'newest_first'] as const;
export type M3uSortOrder = (typeof M3U_SORT_ORDERS)[number];

export const toM3uSortOrder = (value: unknown): M3uSortOrder =>
  M3U_SORT_ORDERS.includes(value as M3uSortOrder) ? (value as M3uSortOrder) : 'oldest_first';

export interface ChannelSettings {
  sub_folder: string | null;
  video_quality: string | null;
  min_duration: number | null;
  max_duration: number | null;
  title_filter_regex: string | null;
  additional_tags: string | null;
  default_rating: string | null;
  auto_download_enabled_tabs: string | null;
  audio_format: string | null;
  skip_video_folder: boolean | null;
  hidden_tabs: string[];
  m3u_enabled: boolean;
  m3u_sort_order: M3uSortOrder;
  auto_removal_protected: boolean;
  auto_removal_keep_recent_count: number | null;
  // Tributary: live recording (YouTube, Rumble, Twitch, Kick)
  record_live: boolean;
  live_vod: 'skip' | 'keep';
  // Tributary: Plex show seasons, or one list newest first
  plex_seasons: 'show' | 'hide';
  // Tributary: a Clips tab on Twitch and Kick channels
  include_clips: boolean;
  // Tributary: channel downloads fetch members-only videos (with cookies)
  download_members_only: boolean;
  // Tributary: creators (the name, empty for none)
  creator: string;
}

export const EMPTY_SETTINGS: ChannelSettings = {
  sub_folder: null,
  video_quality: null,
  min_duration: null,
  max_duration: null,
  title_filter_regex: null,
  additional_tags: null,
  default_rating: null,
  audio_format: null,
  auto_download_enabled_tabs: null,
  skip_video_folder: null,
  hidden_tabs: [],
  m3u_enabled: false,
  m3u_sort_order: 'oldest_first',
  auto_removal_protected: false,
  auto_removal_keep_recent_count: null,
  record_live: false,
  live_vod: 'skip',
  plex_seasons: 'show',
  include_clips: false,
  download_members_only: false,
  creator: '',
};

type Raw = Record<string, unknown>;
const has = (data: Raw, key: string) => Object.prototype.hasOwnProperty.call(data, key);

/** The server's settings (from a GET, or the `settings` of a PUT reply) in the shape the page uses. */
export function normalizeSettings(data: Raw): ChannelSettings {
  return {
    sub_folder: (data.sub_folder as string) || null,
    video_quality: (data.video_quality as string) || null,
    min_duration: (data.min_duration as number) || null,
    max_duration: (data.max_duration as number) || null,
    title_filter_regex: (data.title_filter_regex as string) || null,
    additional_tags: (data.additional_tags as string) || null,
    auto_download_enabled_tabs: (data.auto_download_enabled_tabs as string | null | undefined) ?? 'video',
    audio_format: (data.audio_format as string) || null,
    default_rating: has(data, 'default_rating') ? (data.default_rating as string | null) : null,
    skip_video_folder: has(data, 'skip_video_folder') ? (data.skip_video_folder as boolean | null) : null,
    hidden_tabs: Array.isArray(data.hidden_tabs) ? (data.hidden_tabs as string[]) : [],
    m3u_enabled: data.m3u_enabled === true,
    m3u_sort_order: toM3uSortOrder(data.m3u_sort_order),
    auto_removal_protected: data.auto_removal_protected === true,
    auto_removal_keep_recent_count:
      typeof data.auto_removal_keep_recent_count === 'number' ? data.auto_removal_keep_recent_count : null,
    record_live: data.record_live === true,
    live_vod: data.live_vod === 'keep' ? 'keep' : 'skip',
    plex_seasons: data.plex_seasons === 'hide' ? 'hide' : 'show',
    include_clips: data.include_clips === true,
    download_members_only: data.download_members_only === true,
    creator: typeof data.creator === 'string' ? data.creator : '',
  };
}

/** What the channel page keeps of a save: the settings plus the tabs and creator it changed. */
export type SavedChannelSettings = ChannelSettings & {
  detectedTabs: string[];
  availableTabs: string[];
  creator_id?: number | null;
};

export const parseTabList = (csv: string | null | undefined): string[] =>
  (csv || '').split(',').map((entry) => entry.trim()).filter(Boolean);
