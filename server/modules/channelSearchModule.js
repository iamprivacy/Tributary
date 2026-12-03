const ytDlpRunner = require('./ytDlpRunner');
const ytdlpCommandBuilder = require('./download/ytdlpCommandBuilder');
const logger = require('../logger');
const { Channel } = require('../models');
const youtubeApi = require('./youtubeApi');
const { buildChannelUrl } = require('./constants/youtube');
const platforms = require('./platforms');
const { BOT_CHECK_CODE } = require('./ytdlpBotCheck');

// The other sites answer within their own 20 s; the route allows 60 s in all.
const SITE_SEARCH_TIMEOUT_MS = 45_000;
// Results per other site: enough to find a channel without burying YouTube's.
const SITE_SEARCH_LIMIT = 10;
// The order sites follow YouTube in, as in the client's platform filters
const SITE_ORDER = ['rumble', 'twitch', 'kick', 'odysee', 'bitchute'];

const SEARCH_TIMEOUT_MS = 60_000;
const ALLOWED_COUNTS = [10, 25, 50, 100];

class SearchCanceledError extends Error {
  constructor() { super('Search canceled'); this.name = 'SearchCanceledError'; }
}
class SearchTimeoutError extends Error {
  constructor() { super('Search timed out'); this.name = 'SearchTimeoutError'; }
}

// What the client shows for a site that could not be searched
function siteErrorText(err) {
  if (err instanceof SearchTimeoutError) return 'Search timed out';
  if (err?.code === BOT_CHECK_CODE) return err.message;
  return 'Search failed';
}

// Lowercase letters and digits only, so "Tim Pool", "@timpool" and "TimPool" compare equal
const plain = (text) => String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/**
 * Every site's results in one list: names or handles that are exactly the query
 * first, then each site's best result, then each site's second, and so on. The
 * same creator on several sites ends up side by side at the top.
 */
function mixAcrossSites(results, query) {
  const wanted = plain(query);
  const rankInSite = new Map();
  const seen = {};
  for (const r of results) {
    rankInSite.set(r, seen[r.platform] || 0);
    seen[r.platform] = (seen[r.platform] || 0) + 1;
  }
  const exact = (r) => (wanted && (plain(r.name) === wanted || plain(r.handle) === wanted) ? 0 : 1);
  // Array sort is stable: equal ranks keep the site order (YouTube, then SITE_ORDER)
  return [...results].sort((a, b) => exact(a) - exact(b) || rankInSite.get(a) - rankInSite.get(b));
}

class ChannelSearchModule {
  /**
   * Channels for a name on YouTube and every other site at once. A site that
   * fails is named in errors; only when every site fails does the search
   * fail, with YouTube's error.
   * @returns {Promise<{results: Array<Object>, errors: Object<string, string>}>}
   */
  async searchAllSites(query, count, { signal } = {}) {
    const [youtube, sites] = await Promise.allSettled([
      this.searchChannels(query, count, { signal }),
      this._searchOtherSites(query, Math.min(count, SITE_SEARCH_LIMIT), signal),
    ]);
    if (signal?.aborted) throw new SearchCanceledError();
    if (youtube.status === 'rejected' && youtube.reason instanceof SearchCanceledError) throw youtube.reason;
    if (youtube.status === 'rejected' && sites.status === 'rejected') throw youtube.reason;

    const errors = {};
    let results = [];
    if (youtube.status === 'fulfilled') {
      results = youtube.value;
    } else {
      logger.warn({ err: youtube.reason, query }, 'YouTube channel search failed; other sites still answer');
      errors.youtube = siteErrorText(youtube.reason);
    }
    if (sites.status === 'fulfilled') {
      const others = sites.value.results;
      await this._applySubscriptionStatus(others);
      results = results.concat(others);
      Object.assign(errors, sites.value.errors);
    } else {
      logger.warn({ err: sites.reason, query }, 'Other sites channel search failed');
      for (const site of SITE_ORDER) errors[site] = 'Search failed';
    }
    return { results: mixAcrossSites(results, query), errors };
  }

  // The helper's answer, as search results in SITE_ORDER
  async _searchOtherSites(query, limit, signal) {
    const answer = await platforms.runHelper(['search', query, String(limit)], {
      timeoutMs: SITE_SEARCH_TIMEOUT_MS,
      signal,
    });
    const found = answer.results && typeof answer.results === 'object' ? answer.results : {};
    const results = [];
    const seenIds = new Set();
    for (const site of SITE_ORDER) {
      for (const entry of Array.isArray(found[site]) ? found[site] : []) {
        const channelId = platforms.channelIdFor(site, entry?.channel_id);
        // Only links on the site itself: the card opens them and the add flow reads them
        if (!channelId || seenIds.has(channelId) || platforms.platformForUrl(entry.url) !== site) continue;
        seenIds.add(channelId);
        results.push({
          channelId,
          name: entry.name || entry.handle || String(entry.channel_id),
          handle: entry.handle || null,
          url: entry.url,
          thumbnailUrl: typeof entry.thumbnail === 'string' && /^https:\/\//i.test(entry.thumbnail) ? entry.thumbnail : null,
          subscriberCount: typeof entry.followers === 'number' ? entry.followers : null,
          videoCount: null,
          description: null,
          platform: site,
        });
      }
    }
    const errors = {};
    for (const [site, text] of Object.entries(answer.errors || {})) {
      if (SITE_ORDER.includes(site)) errors[site] = String(text).slice(0, 200);
    }
    return { results, errors };
  }

  async searchChannels(query, count, { signal } = {}) {
    if (!ALLOWED_COUNTS.includes(count)) {
      throw new Error(`count must be one of ${ALLOWED_COUNTS.join(', ')}`);
    }

    let results = null;
    let source = null;

    if (youtubeApi.isAvailable()) {
      try {
        const apiKey = youtubeApi.getApiKey();
        results = await youtubeApi.client.searchChannels(apiKey, query, count, { signal });
        source = 'youtube-api';
      } catch (apiErr) {
        if (apiErr?.code === youtubeApi.YoutubeApiErrorCode.CANCELED) {
          throw new SearchCanceledError();
        }
        logger.warn(
          { err: apiErr, query, code: apiErr?.code },
          'YouTube API searchChannels failed, falling back to yt-dlp'
        );
      }
    }

    if (results === null) {
      const args = ytdlpCommandBuilder.buildChannelSearchArgs(query, count);
      let stdout;
      try {
        stdout = await ytDlpRunner.run(args, { timeoutMs: SEARCH_TIMEOUT_MS, signal });
      } catch (err) {
        if (err.name === 'AbortError') throw new SearchCanceledError();
        if (err.code === 'YTDLP_TIMEOUT') throw new SearchTimeoutError();
        throw err;
      }
      results = this._parseNdjson(stdout, query);
      source = 'yt-dlp';
    }

    // Results keep YouTube's relevance order; publish-date sorting does not
    // apply to channels.
    const withUrls = results.map((r) => ({
      ...r,
      url: buildChannelUrl(r.channelId),
      platform: 'youtube',
    }));
    await this._applySubscriptionStatus(withUrls);
    logger.info({ query, count, resultCount: withUrls.length, source }, 'channel search complete');
    return withUrls;
  }

  _parseNdjson(stdout, query) {
    const lines = stdout.split('\n');
    const results = [];
    const seenIds = new Set();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed);
        const normalized = this._normalize(entry);
        if (!normalized.channelId || seenIds.has(normalized.channelId)) continue;
        seenIds.add(normalized.channelId);
        results.push(normalized);
      } catch (err) {
        logger.warn({ err, query, line: trimmed.slice(0, 200) }, 'skipping unparseable yt-dlp line');
      }
    }
    return results;
  }

  _normalize(entry) {
    let thumbnailUrl = Array.isArray(entry.thumbnails) && entry.thumbnails.length
      ? entry.thumbnails[entry.thumbnails.length - 1].url
      : null;
    if (thumbnailUrl && thumbnailUrl.startsWith('//')) {
      thumbnailUrl = `https:${thumbnailUrl}`;
    }
    const handle = typeof entry.uploader_id === 'string' && entry.uploader_id.startsWith('@')
      ? entry.uploader_id
      : null;
    return {
      channelId: entry.channel_id || entry.id || null,
      name: entry.channel || entry.title || entry.uploader || '',
      handle,
      thumbnailUrl,
      subscriberCount: typeof entry.channel_follower_count === 'number' ? entry.channel_follower_count : null,
      videoCount: typeof entry.playlist_count === 'number' ? entry.playlist_count : null,
      description: typeof entry.description === 'string' ? entry.description : null,
    };
  }

  async _applySubscriptionStatus(results) {
    for (const r of results) r.subscribed = false;
    const channelIds = results.map((r) => r.channelId).filter(Boolean);
    if (channelIds.length === 0) return;
    const existing = await Channel.findAll({
      where: { channel_id: channelIds, enabled: true },
      attributes: ['channel_id'],
    });
    const subscribedIds = new Set(existing.map((c) => c.channel_id));
    for (const r of results) {
      r.subscribed = subscribedIds.has(r.channelId);
    }
  }
}

module.exports = new ChannelSearchModule();
module.exports.SearchCanceledError = SearchCanceledError;
module.exports.SearchTimeoutError = SearchTimeoutError;
module.exports.ALLOWED_COUNTS = ALLOWED_COUNTS;
