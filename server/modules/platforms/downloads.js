// Downloads of single videos from sites other than YouTube. Youtarr's own
// yt-dlp run does the work, given the video's real link; this module holds
// what differs per platform. YouTube links never come here, so YouTube's
// arguments stay exactly Youtarr's.
const path = require('path');
const platforms = require('./index');

// yt-dlp needs a browser's TLS fingerprint for these sites (Rumble answers 403
// otherwise). Kick's extractor already impersonates on its own.
const IMPERSONATE = new Set(['rumble']);

/**
 * A pasted video link, cleaned by the helper's rules (tracking parameters
 * dropped, parts that carry the id kept, such as Kick's ?clip=).
 * @param {string} url
 * @returns {Promise<string>} the cleaned link
 * @throws when the helper refuses the link or it is a channel or playlist
 */
async function cleanVideoLink(url) {
  const answer = await platforms.runHelper(['platform', url]);
  if (!answer.platform || answer.platform === 'youtube' || typeof answer.url !== 'string') {
    throw new Error(`Not a video link: ${url}`);
  }
  if (answer.kind === 'channel' || answer.kind === 'playlist') {
    throw new Error(`A ${answer.kind} link, not a single video: ${url}`);
  }
  return answer.url;
}

/**
 * Groups links by platform (YouTube and other sites under null), keeping
 * their order, so each yt-dlp run has one platform's settings.
 * @param {string[]} urls
 * @returns {Array<{platform: string|null, urls: string[]}>}
 */
function splitByPlatform(urls) {
  const groups = new Map();
  for (const url of urls) {
    const platform = platforms.platformForUrl(url);
    if (!groups.has(platform)) groups.set(platform, { platform, urls: [] });
    groups.get(platform).urls.push(url);
  }
  return [...groups.values()];
}

function valueAfter(args, flag) {
  const index = args.indexOf(flag);
  return index === -1 || index + 1 >= args.length ? -1 : index + 1;
}

/**
 * Changes the arguments Youtarr built for a YouTube run, in place, for a run
 * of another platform's links (before the links are appended):
 * - the format also caps single-file formats, which is all Rumble, Twitch and
 *   Kick offer, so the height limit is not lost to best[ext=mp4];
 * - the skip filter passes videos that lack availability, live_status or
 *   duration (these sites often leave them out);
 * - impersonation where the site needs it;
 * - on Kick, the helper's yt-dlp plugin for past broadcasts, whose own API
 *   call Kick refuses (helper/ytdlp_plugins; clips keep yt-dlp's extractor).
 * @param {string[]} args
 * @param {string} platform
 * @returns {string[]} args
 */
function adaptDownloadArgs(args, platform) {
  const format = valueAfter(args, '-f');
  const height = format === -1 ? null : args[format].match(/\[height<=(\d+)\]/);
  if (height) {
    const capped = `best[height<=${height[1]}][ext=mp4]/best[height<=${height[1]}]/best[ext=mp4]/`;
    args[format] = args[format].replace(/(^|\/)best\[ext=mp4\]\//, `$1${capped}`);
  }

  const filter = valueAfter(args, '--match-filter');
  if (filter !== -1) {
    args[filter] = args[filter]
      .replace(/(^|& )(availability|live_status)!=(?!\?)/g, '$1$2!=?')
      .replace(/(^|& )duration (>=|<=) /g, '$1duration $2? ');
  }

  if (IMPERSONATE.has(platform)) {
    args.push('--impersonate', 'chrome');
  }
  if (platform === 'kick') {
    args.push('--plugin-dirs', path.join(path.dirname(platforms.helperPath()), 'ytdlp_plugins'));
  }
  return args;
}

/**
 * The tracked channel of another platform's downloaded video, read from its
 * info.json: by the platform's own channel id (clips name the streamer's,
 * not the clipper's), then by the channel's link.
 * @param {Object} info - yt-dlp's info.json
 * @returns {Promise<Object|null>} Channel row (channel_id, title, uploader, folder_name)
 */
async function matchDownloadedChannel(info) {
  const platform = platforms.platformForUrl(info && info.webpage_url);
  if (!platform) return null;
  const { Channel } = require('../../models');
  const attributes = ['channel_id', 'title', 'uploader', 'folder_name'];
  if (info.channel_id) {
    const byId = await Channel.findOne({
      where: { platform, platform_channel_id: String(info.channel_id) },
      attributes,
    });
    if (byId) return byId;
  }
  // Twitch VODs carry only the owner's login, the last part of the channel's link.
  const twitchLink = platform === 'twitch' && info.uploader_id ? `https://www.twitch.tv/${info.uploader_id}` : null;
  // Odysee names the channel by claim id (https://odysee.com/@lbry:3fda...), the stored link has the name only.
  const odyseeLink = platform === 'odysee' && info.channel_url ? info.channel_url.replace(/:[0-9a-f]+$/i, '') : null;
  const links = [info.channel_url, info.uploader_url, twitchLink, odyseeLink].filter(Boolean);
  if (links.length === 0) return null;
  return Channel.findOne({ where: { platform, url: links }, attributes });
}

/**
 * Whether a channel id is another platform's (stored as <platform>-<id>).
 * @param {string} channelId
 * @returns {boolean}
 */
function isPlatformChannelId(channelId) {
  return typeof channelId === 'string' && /^(rumble|twitch|kick|odysee|bitchute)-/.test(channelId);
}

module.exports = {
  isOtherPlatformLink: (url) => Boolean(platforms.platformForUrl(url)),
  matchDownloadedChannel,
  isPlatformChannelId,
  cleanVideoLink,
  splitByPlatform,
  adaptDownloadArgs,
};
