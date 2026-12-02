const { Channel } = require('../../models');
const logger = require('../../logger');
const configModule = require('../configModule');
const platforms = require('../platforms');
const channelVideoFetcher = require('../channel/channelVideoFetcher');

// Tributary: what the health cards show. Per platform the last successful check
// (the newest last_fetched_by_tab value of its enabled channels), the tools and a test.
const MAIN_PLATFORMS = ['youtube', 'rumble', 'twitch', 'kick'];
const CLIP_PLATFORMS = ['twitch', 'kick'];
const TEST_TIMEOUT_MS = 90 * 1000;
const HELPER_PURPOSE = 'Reads Rumble, Twitch, Kick, Odysee and BitChute';

const platformOf = (channel) => channel.platform || 'youtube';

// The newest time among a channel's tabs, as a millisecond number (null when none)
function newestCheck(channel) {
  let times;
  try {
    times = Object.values(JSON.parse(channel.lastFetchedByTab || '{}')).filter(Boolean).map((v) => new Date(v).getTime());
  } catch {
    return null;
  }
  times = times.filter((time) => Number.isFinite(time));
  return times.length ? Math.max(...times) : null;
}

class PlatformHealth {
  constructor() {
    this.MAIN_PLATFORMS = MAIN_PLATFORMS;
  }

  async platforms() {
    const channels = await Channel.findAll({
      where: { enabled: true },
      attributes: ['platform', 'uploader', 'lastFetchedByTab'],
    });
    const byPlatform = new Map(MAIN_PLATFORMS.map((name) => [name, []]));
    for (const channel of channels) {
      const name = platformOf(channel);
      if (!byPlatform.has(name)) byPlatform.set(name, []);
      byPlatform.get(name).push(channel);
    }
    const extra = [...byPlatform.keys()].filter((name) => !MAIN_PLATFORMS.includes(name)).sort();
    const livePlatforms = require('../live/liveRecorder').LIVE_PLATFORMS;

    return [...MAIN_PLATFORMS, ...extra].map((name) => {
      const rows = byPlatform.get(name);
      let newest = null;
      for (const channel of rows) {
        const time = newestCheck(channel);
        if (time !== null && (newest === null || time > newest.time)) newest = { time, channel };
      }
      return {
        name,
        channels: rows.length,
        recordsLive: livePlatforms.includes(name),
        listsClips: CLIP_PLATFORMS.includes(name),
        lastCheck: newest ? new Date(newest.time).toISOString() : null,
        lastCheckChannel: newest ? newest.channel.uploader : null,
      };
    });
  }

  async tools(getCachedYtDlpVersion) {
    const youtube = getCachedYtDlpVersion ? getCachedYtDlpVersion() : null;
    const rows = [{
      name: 'yt-dlp (YouTube)',
      version: youtube || null,
      purpose: 'Downloads YouTube videos',
      problem: youtube ? null : 'Not found',
    }];
    try {
      const hardware = (configModule.getConfig() || {}).hardwareEncoding === true;
      rows.push(...await platforms.runHelper(['tools'], { input: { hardware }, timeoutMs: 30000 }));
    } catch (error) {
      rows.push({ name: 'Platform helper', version: null, purpose: HELPER_PURPOSE, problem: error.message });
    }
    return rows;
  }

  // Lists a few videos of the platform's most recently checked channel; fetchChannelVideos
  // only lists (it reads the channel row and writes nothing), so a test changes no data.
  async test(platform) {
    if (typeof platform !== 'string' || !/^[a-z]+$/.test(platform)) {
      const error = new Error('Unknown platform');
      error.status = 400;
      throw error;
    }
    const channels = (await Channel.findAll({
      where: { enabled: true },
      attributes: ['channel_id', 'platform', 'uploader', 'lastFetchedByTab'],
    })).filter((channel) => platformOf(channel) === platform);
    // The most recently checked channel; one never checked comes last
    const channel = [...channels].sort((a, b) => (newestCheck(b) ?? -1) - (newestCheck(a) ?? -1))[0];
    if (!channel) {
      return { ok: false, channel: null, videos: 0, seconds: 0, message: 'Add a channel from this platform to test it' };
    }

    const started = Date.now();
    let timer;
    let count = 0;
    let error = null;
    try {
      const listed = await Promise.race([
        channelVideoFetcher.fetchChannelVideos(channel.channel_id, new Date().toISOString(), 'videos'),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('No answer in 90 seconds')), TEST_TIMEOUT_MS);
        }),
      ]);
      count = ((listed && listed.videos) || []).length;
    } catch (err) {
      logger.warn({ err, platform, channelId: channel.channel_id }, 'Platform test failed');
      error = err.message || 'Failed';
    } finally {
      clearTimeout(timer);
    }
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    let message = error;
    if (!error) {
      message = count
        ? `Listed ${count} video${count === 1 ? '' : 's'} in ${seconds} s`
        : 'Listed no videos: the platform may be unreachable, or the channel has none it can download';
    }
    return {
      ok: count > 0 && !error,
      channel: { channelId: channel.channel_id, uploader: channel.uploader },
      videos: count,
      seconds,
      message,
    };
  }
}

module.exports = new PlatformHealth();
