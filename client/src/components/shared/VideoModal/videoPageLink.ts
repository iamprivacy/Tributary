import { VideoModalData } from './types';
import { youtubeVideoUrl } from '../../../utils/youtubeUrls';
import { Platform, platformFor } from '../../../platforms';

// Tributary: the video's own page; another platform's video keeps its link
// and names that platform, a YouTube video links to youtube.com
export function videoPageLink(video: Pick<VideoModalData, 'url' | 'platform' | 'youtubeId'>): {
  href: string;
  otherPlatform: Platform | null;
  label: string;
} {
  const otherPlatform = video.url ? platformFor(video.platform) : null;
  return {
    href: video.url ?? youtubeVideoUrl(video.youtubeId),
    otherPlatform,
    label: `Open in ${otherPlatform ? otherPlatform.label : 'YouTube'}`,
  };
}
