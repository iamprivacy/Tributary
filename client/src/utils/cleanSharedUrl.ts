// Strips tracking from a pasted link before Tributary sends it anywhere.
// Share links carry tags that tie the link to whoever shared it (YouTube's
// si, Rumble's e9s) or to the page it came from (utm_*, fbclid). They are
// never needed to find a video.
//
// - Known platforms keep only what identifies the video or channel (for
//   YouTube that's v and list, for Kick a clip link's clip; the others
//   need nothing)
// - Other sites lose the well-known tracking parameters and keep the rest,
//   which they may need
// - The fragment (#...) always goes

// Query parameters each platform needs, by host suffix
const KEEP_BY_HOST: Array<{ hosts: string[]; keep: string[] }> = [
  { hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'], keep: ['v', 'list'] },
  { hosts: ['rumble.com'], keep: [] },
  { hosts: ['twitch.tv'], keep: [] },
  { hosts: ['kick.com'], keep: ['clip'] },
  { hosts: ['odysee.com'], keep: [] },
  { hosts: ['bitchute.com'], keep: [] },
];

// Tracking parameters removed from links on any other site
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid', 'ttclid',
  'igshid', 'igsh', 'mc_cid', 'mc_eid', 'mkt_tok', '_hsenc', '_hsmi', 'li_fat_id',
  'si', 'e9s', 'ref', 'ref_src', 'ref_url', 'referrer', 'share_source', 'spm',
]);
const TRACKING_PREFIXES = ['utm_', 'tt_'];

const isTracking = (name: string) => {
  const lower = name.toLowerCase();
  return TRACKING_PARAMS.has(lower) || TRACKING_PREFIXES.some((prefix) => lower.startsWith(prefix));
};

const hostMatches = (hostname: string, host: string) => hostname === host || hostname.endsWith(`.${host}`);

// The link without tracking, or the input unchanged when it isn't a URL
export function cleanSharedUrl(input: string): string {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return input;
  }
  if (!url.hostname.includes('.')) return input;

  const hostname = url.hostname.toLowerCase();
  const known = KEEP_BY_HOST.find(({ hosts }) => hosts.some((host) => hostMatches(hostname, host)));
  const kept = new URLSearchParams();
  url.searchParams.forEach((value, name) => {
    const keep = known ? known.keep.includes(name) : !isTracking(name);
    if (keep) kept.append(name, value);
  });

  url.search = kept.toString();
  url.hash = '';
  return url.toString();
}
