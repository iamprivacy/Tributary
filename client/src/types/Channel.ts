import type { ChannelStorage } from '../components/shared/StorageRing';
export type ChannelTabType = 'videos' | 'shorts' | 'streams' | 'clips'; // Tributary: clips on Twitch and Kick

// Public-video download stats for one channel tab. total is YouTube's count
// (null until looked up); percent is null without a usable total.
export interface TabDownloadStats {
  total: number | null;
  fetchedAt: string | null;
  downloaded: number;
  ignored: number;
  percent: number | null;
  // Channel page only: public videos loaded into Tributary's listing.
  loaded?: number;
}

export type TabDownloadStatsByTab = Partial<Record<ChannelTabType, TabDownloadStats>>;

export interface Channel {
  database_id?: number;
  url: string;
  // Tributary: the source platform; youtube when absent
  platform?: string;
  // False for a channel only looked at, not subscribed to (or one removed)
  enabled?: boolean;
  uploader: string;
  channel_id?: string;
  description?: string;
  title?: string;
  auto_download_enabled_tabs?: string;
  // Effective (detected minus user-hidden) tab list, comma-separated.
  available_tabs?: string | null;
  // User-hidden tabs, comma-separated. Only present on the settings endpoint.
  hidden_tabs?: string | null;
  sub_folder?: string | null;
  video_quality?: string | null;
  min_duration?: number | null;
  max_duration?: number | null;
  title_filter_regex?: string | null;
  audio_format?: string | null;
  default_rating?: string | null;
  terminated_at?: string | null;
  auto_removal_protected?: boolean;
  auto_removal_keep_recent_count?: number | null;
  // Tributary: live recording
  record_live?: boolean;
  live_vod?: 'skip' | 'keep';
  plex_seasons?: 'show' | 'hide';
  // Tributary: Twitch and Kick channels list their clips on a Clips tab
  include_clips?: boolean;
  // Tributary: channel downloads fetch members-only videos (with cookies)
  download_members_only?: boolean;
  creator_id?: number | null; // Tributary: creators
  // Only on /getchannels entries.
  tab_download_stats?: TabDownloadStatsByTab;
  // Tributary: bytes on disk by kind, for the storage ring. Only on /getchannels entries.
  storage?: ChannelStorage;
}
