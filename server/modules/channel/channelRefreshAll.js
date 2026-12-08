const logger = require('../../logger');
const { TAB_TYPES, MEDIA_TAB_TYPE_MAP } = require('../tabsUtils');
// Loaded on first use, like the other dependencies below: it brings in the YouTube tools
const isThrottleFailure = (err) => require('./tabCountSources').isThrottleFailure(err);

// How many channels are listed at once, and how long a worker waits between
// channels, so a large library does not hit the sources all together.
const REFRESH_CONCURRENCY = 2;
const REFRESH_GAP_MS = 2000;
const REFRESH_TYPE = 'refreshAll';

const defaultDeps = () => {
  const Channel = require('../../models/channel');
  const ChannelVideo = require('../../models/channelvideo');
  const platforms = require('../platforms');
  const tabState = require('./tabState');
  const channelVideoFetcher = require('./channelVideoFetcher');
  const { sleep } = require('../filesystem/sleep');
  return {
    listChannels: () => Channel.findAll({ where: { enabled: true, terminated_at: null } }),
    tabsFor: (channel) => {
      if (platforms.isOtherPlatform(channel)) return platforms.platformTabs(channel);
      const tabs = channel.available_tabs
        ? tabState.computeEffectiveTabs(channel.available_tabs, channel.hidden_tabs)
        : [];
      return tabs.length > 0 ? tabs : [TAB_TYPES.VIDEOS];
    },
    // One query, not the whole tab read and matched against downloads for one date.
    // publishedAt is stored as an ISO string, which sorts as a date.
    newestVideoDate: (channelId, tabType) => ChannelVideo.max('publishedAt', {
      where: { channel_id: channelId, media_type: MEDIA_TAB_TYPE_MAP[tabType] || 'video' },
    }),
    refreshTab: (channel, tabType, mostRecentVideoDate) => channelVideoFetcher.refreshTabTracked(
      channel, channel.channel_id, tabType, { type: REFRESH_TYPE, mostRecentVideoDate }
    ),
    sleep,
  };
};

/**
 * Refreshes every subscribed channel's video listing, using the same
 * per-tab refresh a channel page runs, a few channels at a time.
 * One run at a time; its progress is readable while it runs and after.
 */
class ChannelRefreshAll {
  constructor(deps = null, { concurrency = REFRESH_CONCURRENCY, gapMs = REFRESH_GAP_MS } = {}) {
    this.deps = deps;
    this.concurrency = concurrency;
    this.gapMs = gapMs;
    this.state = null;
    this.cancelRequested = false;
  }

  _d() {
    if (!this.deps) this.deps = defaultDeps();
    return this.deps;
  }

  isRunning() {
    return Boolean(this.state && this.state.status === 'running');
  }

  getStatus() {
    if (!this.state) return { status: 'idle' };
    const { queue, ...rest } = this.state;
    return { ...rest, remaining: queue.length };
  }

  cancel() {
    if (!this.isRunning()) return false;
    this.cancelRequested = true;
    this.state.queue.length = 0;
    return true;
  }

  /**
   * Queue every subscribed channel and start refreshing.
   * @returns {Promise<{started: boolean, status: Object}>} started is false when a run is already going
   */
  async start() {
    if (this.isRunning()) return { started: false, status: this.getStatus() };
    // Claim the run before the first await so two requests cannot both start one.
    this.state = { status: 'running', total: 0, done: 0, failed: 0, newVideos: 0, throttled: false, current: [], startedAt: new Date().toISOString(), queue: [] };
    this.cancelRequested = false;
    let channels;
    try {
      channels = await this._d().listChannels();
    } catch (err) {
      this.state.status = 'failed';
      this.state.finishedAt = new Date().toISOString();
      throw err;
    }
    this.state.queue = [...channels];
    this.state.total = channels.length;
    this._run().catch((err) => logger.error({ err }, 'Refresh all channels crashed'));
    return { started: true, status: this.getStatus() };
  }

  async _run() {
    const state = this.state;
    const worker = async () => {
      let first = true;
      while (state.queue.length > 0) {
        if (!first) await this._d().sleep(this.gapMs);
        first = false;
        const channel = state.queue.shift();
        if (!channel) break;
        const name = channel.uploader || channel.title || channel.channel_id;
        state.current.push(name);
        try {
          const added = await this._refreshChannel(channel);
          state.newVideos += added;
        } catch (err) {
          state.failed += 1;
          if (isThrottleFailure(err)) {
            // Every further listing would reach YouTube too, as the feed check knows
            logger.warn({ err, channelId: channel.channel_id }, 'Refresh all: YouTube throttled a listing, stopping the run');
            state.throttled = true;
            this.cancel();
          } else {
            logger.warn({ err, channelId: channel.channel_id }, 'Refresh all: channel listing failed');
          }
        } finally {
          state.current = state.current.filter((n, i, all) => i !== all.indexOf(name));
          state.done += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, state.queue.length) }, worker));
    state.status = this.cancelRequested ? 'cancelled' : 'complete';
    state.current = [];
    state.finishedAt = new Date().toISOString();
    logger.info({ total: state.total, done: state.done, failed: state.failed, newVideos: state.newVideos, status: state.status }, 'Refresh all channels finished');
  }

  // A channel counts as failed when any of its tabs failed; tabs already
  // being listed elsewhere are skipped. A throttled tab ends the channel at once.
  async _refreshChannel(channel) {
    const d = this._d();
    let added = 0;
    let failure = null;
    for (const tabType of d.tabsFor(channel)) {
      try {
        const date = await d.newestVideoDate(channel.channel_id, tabType);
        const result = await d.refreshTab(channel, tabType, date);
        if (!result.skipped) added += result.newVideos || 0;
      } catch (err) {
        if (isThrottleFailure(err)) throw err;
        failure = failure || err;
      }
    }
    if (failure) throw failure;
    return added;
  }
}

module.exports = new ChannelRefreshAll();
module.exports.ChannelRefreshAll = ChannelRefreshAll;
