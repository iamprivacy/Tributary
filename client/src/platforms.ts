// The video platforms Tributary archives, with the icon and brand color the
// UI marks each channel and video with. Icons are Simple Icons (CC0) via
// react-icons, except BitChute's, which is the site's own favicon (Simple
// Icons has none); colors are the brands' own.

import { createElement } from 'react';
import type { CSSProperties, ReactElement } from 'react';
import type { IconType } from 'react-icons';
import { SiKick, SiOdysee, SiRumble, SiTwitch, SiYoutube } from 'react-icons/si';
import { Globe } from 'lucide-react';

interface IconProps {
  size?: number | string;
  color?: string;
  className?: string;
  style?: CSSProperties;
}

type IconComponent = (props: IconProps) => ReactElement | null;

// react-icons components return ReactNode, which the client's React 18.2
// types don't accept in JSX. Icons are plain functions without hooks, so
// they can be called directly.
const brandIcon = (icon: IconType): IconComponent => (props) => icon(props) as ReactElement;

const GlobeIcon: IconComponent = (props) => createElement(Globe, props);

// bcfiles.bitchute.com/img/icons/favicon144x144.svg, filled like react-icons (currentColor unless colored)
const BITCHUTE_PATHS = [
  'M99.9,68.9c-2.6,19.7-20.9,33.5-40.6,30.9-9.4-1.2-18-6.2-23.8-13.8l-28.2,7.7c16.4,31.3,55.1,43.3,86.4,26.9,22-11.4,35.4-34.6,34.3-59.3l-28.1,7.6Z',
  'M60.7.1C25.3,2-1.7,32.1.1,67.4c.5,9.1,2.9,18.1,7.2,26.2l22.4-18.3c-6.4-18.8,3.7-39.2,22.5-45.6,9.9-3.3,20.9-2.2,29.8,3l22.4-18.3C92.2,4.4,76.6-.7,60.7.1Z',
];
const BitChuteIcon: IconComponent = ({ size = '1em', color, className, style }) =>
  createElement(
    'svg',
    { viewBox: '0 0 128 128', width: size, height: size, fill: color || 'currentColor', className, style, 'aria-hidden': true },
    ...BITCHUTE_PATHS.map((d) => createElement('path', { key: d, d }))
  );

export interface Platform {
  key: string;
  label: string;
  color: string;
  Icon: IconComponent;
}

const KNOWN: Platform[] = [
  { key: 'youtube', label: 'YouTube', color: '#FF0000', Icon: brandIcon(SiYoutube) },
  { key: 'rumble', label: 'Rumble', color: '#85C742', Icon: brandIcon(SiRumble) },
  { key: 'twitch', label: 'Twitch', color: '#9146FF', Icon: brandIcon(SiTwitch) },
  { key: 'kick', label: 'Kick', color: '#53FC19', Icon: brandIcon(SiKick) },
  { key: 'odysee', label: 'Odysee', color: '#EF1970', Icon: brandIcon(SiOdysee) },
  { key: 'bitchute', label: 'BitChute', color: '#EF4137', Icon: BitChuteIcon },
];

const BY_KEY = new Map(KNOWN.map((platform) => [platform.key, platform]));

// What keeping up with a channel is called on its site
const FOLLOW_SITES = new Set(['twitch', 'kick']);
export function followWords(key: string | null | undefined): { action: string; done: string } {
  return FOLLOW_SITES.has((key ?? '').toLowerCase())
    ? { action: 'Follow', done: 'Following' }
    : { action: 'Subscribe', done: 'Subscribed' };
}

// The order platforms appear in filters
export const PLATFORM_ORDER = KNOWN.map((platform) => platform.key);

// Any other site yt-dlp handles is stored under its extractor name
export function platformFor(key: string | null | undefined): Platform {
  const normalized = (key ?? '').toLowerCase();
  const known = BY_KEY.get(normalized);
  if (known) return known;
  const label = normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Other';
  return { key: normalized || 'other', label, color: '#64748B', Icon: GlobeIcon };
}

// The platforms present in a list, in filter order, then any others by name
export function platformsIn(keys: Array<string | null | undefined>): Platform[] {
  const present = Array.from(new Set(keys.map((key) => platformFor(key).key)));
  return present
    .map((key) => platformFor(key))
    .sort((a, b) => {
      const ai = PLATFORM_ORDER.indexOf(a.key);
      const bi = PLATFORM_ORDER.indexOf(b.key);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? Infinity : ai) - (bi === -1 ? Infinity : bi);
      return a.label.localeCompare(b.label);
    });
}

// Hosts per platform, as in the server's platforms module. A subdomain counts too.
const HOSTS: Record<string, string[]> = {
  rumble: ['rumble.com'],
  twitch: ['twitch.tv'],
  kick: ['kick.com'],
  odysee: ['odysee.com'],
  bitchute: ['bitchute.com'],
};

// YouTube's links stay on Youtarr's own path
const YOUTUBE_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];

// Any other site yt-dlp reads (the server's 'generic'): single videos only, no channels
export const OTHER_SITE = 'other';

const onHost = (host: string, hosts: string[]) => hosts.some((h) => host === h || host.endsWith(`.${h}`));

// The platform a link is on, OTHER_SITE for an http(s) link to any other named
// site, or null for YouTube and bad input (as the server's platformForUrl)
export function platformOfUrl(url: string | null | undefined): string | null {
  const text = (url ?? '').trim();
  if (!text) return null;
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`).hostname
      .toLowerCase()
      .replace(/\.$/, '');
  } catch {
    return null;
  }
  const found = Object.entries(HOSTS).find(([, hosts]) => onHost(host, hosts));
  if (found) return found[0];
  if (onHost(host, YOUTUBE_HOSTS)) return null;
  return /^https?:\/\//i.test(text) && host.includes('.') ? OTHER_SITE : null;
}

// Another platform's channel id is stored as <platform>-<id> (the server's isPlatformChannelId)
export function isPlatformChannelId(id: string | null | undefined): boolean {
  return Boolean(id && Object.keys(HOSTS).some((key) => id.startsWith(`${key}-`)));
}

// The name of the site a channel or video is on; YouTube when none is stored
// (the server's channel.platform || 'youtube')
export function platformLabel(key: string | null | undefined): string {
  return platformFor(key || 'youtube').label;
}

// "YouTube, Rumble, Twitch, Kick, Odysee and BitChute", for prompts that take any of them
export function supportedSitesText(): string {
  const labels = KNOWN.map((platform) => platform.label);
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// The site a pasted or stored link is on: the platform's name, or the host
// for any other site
export function siteLabelForUrl(url: string): string {
  const platform = platformOfUrl(url);
  if (platform !== OTHER_SITE) return platformLabel(platform);
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '');
  } catch {
    return 'the site';
  }
}
