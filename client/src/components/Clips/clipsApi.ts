// Tributary: clips. Calls step 03's routes (server/routes/clips.js) with
// axios and the x-access-token header. Media elements cannot send headers,
// so their URLs carry ?token= instead (the routes accept it).
import axios from 'axios';

export type ClipStatus = 'making' | 'ready' | 'failed' | 'missing';

export interface Clip {
  id: number;
  channelId: string;
  channelName: string | null;
  // Null once the video it was cut from is gone
  videoId: number | null;
  videoTitle: string | null;
  title: string;
  // Seconds of the video's timeline, as marked
  startSeconds: number;
  endSeconds: number;
  // The saved file's length once made (an instant cut runs a little longer)
  duration: number | null;
  exact: boolean;
  status: ClipStatus;
  filePath: string | null;
  fileSize: number | null;
  errorMessage: string | null;
  createdAt: string | null;
  finishedAt: string | null;
}

export interface ClipPage {
  clips: Clip[];
  total: number;
}

// What the clip editor plays for a video
export interface ClipSource {
  video: {
    id: number;
    youtubeId: string;
    title: string | null;
    channelId: string;
    channelName: string | null;
    platform: string | null;
    url: string | null;
    liveState: string | null;
    duration: number | null;
  };
  // file: the saved file; live: the preview of a recording; null: nothing to clip yet
  mode: 'file' | 'live' | null;
  // How much of it can be clipped so far
  seconds: number | null;
  recording: boolean;
  // Watched, not recorded: gone when the watch ends, unless it is kept
  watching?: boolean;
  audioOnly: boolean;
  src: string | null;
  // Lower heights the live preview can play at, for the player's quality menu (none for a file)
  qualities?: number[];
  // The live preview's video codecs besides H.264 (hevc, av1, vp9), which not every browser plays
  previewCodecs?: string[];
  // Settings > Core: whether streams get a preview while they record
  livePreview: boolean;
}

export interface NewClip {
  start: number;
  end: number;
  title?: string;
  exact?: boolean;
}

const auth = (token: string | null) => ({ 'x-access-token': token ?? '' });

export const getClipSource = async (token: string | null, videoId: number | string) =>
  (await axios.get<ClipSource>(`/api/videos/${videoId}/clip-source`, { headers: auth(token) })).data;

// How loud each step (in seconds) of each channel is, in dB from -60 (silent) to 0; right is null when
// the sound is mono. Ask again while making
export interface SoundLevels {
  step: number;
  left: number[];
  right: number[] | null;
  making: boolean;
  complete: boolean;
}

export const getSoundLevels = async (token: string | null, videoId: number | string) =>
  (await axios.get<SoundLevels>(`/api/videos/${videoId}/sound-levels`, { headers: auth(token) })).data;

// Answers at once with the clip, still 'making'; a clipsUpdated event follows
export const makeClip = async (token: string | null, videoId: number | string, clip: NewClip) =>
  (await axios.post<Clip>(`/api/videos/${videoId}/clips`, clip, { headers: auth(token) })).data;

export const listClips = async (
  token: string | null,
  query: { video_id?: number; channel_id?: string; limit?: number; offset?: number } = {}
) => (await axios.get<ClipPage>('/api/clips', { headers: auth(token), params: query })).data;

export const deleteClip = async (token: string | null, id: number) =>
  (await axios.delete<{ message: string }>(`/api/clips/${id}`, { headers: auth(token) })).data;

const withToken = (url: string, token: string | null, joiner: '?' | '&' = '?') =>
  `${url}${joiner}token=${encodeURIComponent(token ?? '')}`;

// The live preview's playlist at a lower height; null height is the preview as recorded
export const previewAtQuality = (src: string, height: number | null) =>
  (height ? src.replace(/index\.m3u8$/, `q/${height}/index.m3u8`) : src);

// A codec string each preview codec is checked by, at a level high enough for 1440p60
const CODEC_CHECKS: Record<string, string> = {
  hevc: 'hvc1.1.6.L153.B0',
  av1: 'av01.0.13M.08',
  vp9: 'vp09.00.51.08',
};

/**
 * Whether this browser can play a live preview holding these codecs (ClipSource.previewCodecs).
 * Without Media Source Extensions (Safari's own player on an iPhone) the browser is left to try.
 */
export const previewPlayable = (codecs: string[] | undefined) => {
  if (!codecs || codecs.length === 0) return true;
  const source = (window as unknown as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource
    ?? (typeof MediaSource === 'undefined' ? undefined : MediaSource);
  if (!source || typeof source.isTypeSupported !== 'function') return true;
  return codecs.every((codec) => !CODEC_CHECKS[codec] || source.isTypeSupported(`video/mp4; codecs="${CODEC_CHECKS[codec]}"`));
};

// The names people know the codecs by
export const codecName = (codec: string) => ({ hevc: 'HEVC', av1: 'AV1', vp9: 'VP9' }[codec] ?? codec.toUpperCase());

export const streamUrl = (src: string, token: string | null) => withToken(src, token);
export const clipPlayUrl = (id: number, token: string | null) => withToken(`/api/clips/${id}/play`, token);
export const clipDownloadUrl = (id: number, token: string | null) =>
  `${withToken(`/api/clips/${id}/play`, token)}&download=1`;
export const clipThumbnailUrl = (id: number, token: string | null) => withToken(`/api/clips/${id}/thumbnail`, token);

export const errorText = (err: unknown, fallback: string): string =>
  (axios.isAxiosError(err) ? err.response?.data?.error : null) || fallback;

export const formatClipTime = (seconds: number, tenths = false): string => {
  const whole = Math.max(0, seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  const secondsText = tenths ? rest.toFixed(1).padStart(4, '0') : String(Math.floor(rest)).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secondsText}` : `${minutes}:${secondsText}`;
};
