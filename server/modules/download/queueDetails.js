// The Downloads page queue: each running or queued job with the videos it
// holds (title, channel, thumbnail, state) or, for a channel check, the
// channels it will read. Read on demand; nothing here is stored.
const { Op } = require('sequelize');
const ChannelVideo = require('../../models/channelvideo');
const Video = require('../../models/video');
const Channel = require('../../models/channel');
const jobRegistry = require('../job/jobRegistry');
const videoActivity = require('./videoActivity');
const { isSpecificUrlDownloadJob, CHANNEL_DOWNLOAD_LABEL } = require('./jobTypes');
const { normalizeUrlToVideoId } = require('../youtubeUrlParser');
const platforms = require('../platforms');
const videoOembedEnricher = require('../videoOembedEnricher');
const logger = require('../../logger');

// A Download All can hold thousands of links; the page shows far fewer.
const MAX_VIDEOS_PER_JOB = 200;
const MAX_FOUND_VIDEOS = 60;

// Titles of YouTube links the app has never listed, looked up in the
// background (oEmbed is rate limited) and shown on the next read.
// id -> { title, channelName }, or null while the lookup runs or after it found nothing.
const lookedUp = new Map();
const MAX_LOOKUPS_PER_READ = 30;
const MAX_REMEMBERED = 2000;

function lookUpTitles(ids) {
  const wanted = ids.filter((id) => !lookedUp.has(id)).slice(0, MAX_LOOKUPS_PER_READ);
  if (!wanted.length) return;
  // shortcut: forgets every title once full, fine for a queue that turns over
  if (lookedUp.size > MAX_REMEMBERED) lookedUp.clear();
  wanted.forEach((id) => lookedUp.set(id, null));
  videoOembedEnricher.enrichByIds(wanted)
    .then((found) => Object.entries(found).forEach(([id, meta]) => lookedUp.set(id, meta)))
    .catch((err) => logger.warn({ err }, 'Could not look up queued video titles'));
}

const youtubeIdOf = (url) => {
  try { return normalizeUrlToVideoId(url).id; } catch { return null; }
};

/** The order jobs run in: the running one, then Pending in registry order. */
function queuedJobs() {
  const jobs = Object.entries(jobRegistry.getAllJobs()).map(([id, job]) => ({ ...job, id }));
  return [
    ...jobs.filter((job) => job.status === 'In Progress'),
    ...jobs.filter((job) => job.status === 'Pending'),
  ];
}

function thumbnailFor(youtubeId, listed, downloaded) {
  if (downloaded && downloaded.filePath && youtubeId) return `/images/videothumb-${youtubeId}.jpg`;
  if (listed && listed.thumbnail) return listed.thumbnail;
  return youtubeId && !listed?.video_url ? `https://i.ytimg.com/vi/${youtubeId}/mqdefault.jpg` : null;
}

/**
 * @param {Object} [current] - The live monitor's { jobId, youtubeId, title, channelName }
 * @returns {Promise<{ jobs: Array<Object> }>}
 */
async function build(current = {}) {
  const jobs = queuedJobs();
  const plans = jobs.map((job) => {
    const urls = isSpecificUrlDownloadJob(job.jobType) && Array.isArray(job.data?.urls) ? job.data.urls : null;
    const channels = (job.data?.groups || []).flatMap((group) => group.channels || []);
    // A running job too big to list shows its links from a few before the one downloading, or the first still to come.
    let start = 0;
    if (urls && job.status === 'In Progress' && urls.length > MAX_VIDEOS_PER_JOB) {
      const activity = videoActivity.statesForJob(job.id);
      const ids = urls.map(youtubeIdOf);
      let first = ids.findIndex((id) => activity.get(id) === 'downloading');
      if (first < 0) first = ids.findIndex((id) => activity.has(id));
      // A job resumed after a restart holds none of its links: the one yt-dlp is on
      if (first < 0 && current.jobId === job.id && current.youtubeId) first = ids.indexOf(current.youtubeId);
      // Every link passed and none held: the job is wrapping up after its last one
      // shortcut: a resumed job looks the same until yt-dlp names its first video, so it shows its end for those seconds; claim restored jobs' links if that matters
      if (first < 0 && ids.every(Boolean)) first = urls.length - 1;
      // shortcut: other platforms' links aren't tracked per video, so a job with only those left shows its first links; track them if that matters
      start = first < 0 ? 0 : Math.max(0, first - 5);
    }
    return { job, urls, start, channels, isChannelCheck: !urls && (job.jobType || '').includes(CHANNEL_DOWNLOAD_LABEL) };
  });

  // One read per table for every job together.
  const ids = new Set();
  const otherUrls = new Set();
  for (const { urls, start } of plans) {
    for (const url of (urls || []).slice(start, start + MAX_VIDEOS_PER_JOB)) {
      const id = youtubeIdOf(url);
      if (id) ids.add(id); else otherUrls.add(url);
    }
  }
  if (current.youtubeId) ids.add(current.youtubeId);
  const running = plans.find((plan) => plan.job.status === 'In Progress');
  // The newest found, oldest of them first: the page shows the list in reverse.
  const found = running?.isChannelCheck && running.job.timeInitiated
    ? (await Video.findAll({
      where: { last_downloaded_at: { [Op.gte]: new Date(running.job.timeInitiated) } },
      order: [['last_downloaded_at', 'DESC']],
      limit: MAX_FOUND_VIDEOS,
    })).reverse()
    : [];
  for (const video of found) ids.add(video.youtubeId);

  const or = [];
  if (ids.size) or.push({ youtube_id: [...ids] });
  if (otherUrls.size) or.push({ video_url: [...otherUrls] });
  const listedRows = or.length ? await ChannelVideo.findAll({ where: { [Op.or]: or } }) : [];
  for (const row of listedRows) ids.add(row.youtube_id);
  const videoOr = [];
  if (ids.size) videoOr.push({ youtubeId: [...ids] });
  if (otherUrls.size) videoOr.push({ video_url: [...otherUrls] });
  const downloadedRows = videoOr.length ? await Video.findAll({ where: { [Op.or]: videoOr } }) : [];
  const channelIds = new Set([
    ...listedRows.map((row) => row.channel_id),
    ...downloadedRows.map((row) => row.channel_id),
    ...plans.flatMap((plan) => plan.channels.map((channel) => channel.channel_id)),
  ].filter(Boolean));
  const channelRows = channelIds.size ? await Channel.findAll({ where: { channel_id: [...channelIds] } }) : [];

  const listedById = new Map(listedRows.map((row) => [row.youtube_id, row]));
  const listedByUrl = new Map(listedRows.filter((row) => row.video_url).map((row) => [row.video_url, row]));
  const downloadedById = new Map(downloadedRows.map((row) => [row.youtubeId, row]));
  const downloadedByUrl = new Map(downloadedRows.filter((row) => row.video_url).map((row) => [row.video_url, row]));
  const channelById = new Map(channelRows.map((row) => [row.channel_id, row]));
  const channelName = (row) => row && (row.uploader || row.title) || null;

  const describe = (job, { url = null, youtubeId = null, state }) => {
    const listed = (youtubeId && listedById.get(youtubeId)) || (url && listedByUrl.get(url)) || null;
    const id = youtubeId || listed?.youtube_id || null;
    const downloaded = (id && downloadedById.get(id)) || (url && downloadedByUrl.get(url)) || null;
    const channelId = listed?.channel_id || downloaded?.channel_id || null;
    const isCurrent = current.jobId === job.id && id && current.youtubeId === id;
    if (state === 'queued' && isCurrent) state = 'downloading';
    // Gone from the queue: saved during this job, or skipped (already had it, failed).
    if (state === 'finished') {
      const savedAt = downloaded?.last_downloaded_at ? new Date(downloaded.last_downloaded_at).getTime() : 0;
      state = savedAt && savedAt >= (job.timeInitiated || 0) ? 'done' : 'skipped';
    }
    return {
      id,
      url: url || downloaded?.video_url || listed?.video_url || null,
      state,
      title: listed?.title || downloaded?.youTubeVideoName || (isCurrent && current.title) || lookedUp.get(id)?.title || null,
      channelId,
      channelName: channelName(channelById.get(channelId)) || downloaded?.youTubeChannelName
        || (isCurrent && current.channelName) || lookedUp.get(id)?.channelName || null,
      platform: platforms.platformForUrl(url || listed?.video_url || '') || 'youtube',
      thumbnail: thumbnailFor(id, listed, downloaded),
      duration: listed?.duration ?? downloaded?.duration ?? null,
    };
  };

  const result = {
    jobs: plans.map(({ job, urls, start, channels, isChannelCheck }) => {
      const out = { jobId: job.id, jobType: job.jobType, status: job.status, total: 0, channels: [], videos: [] };
      if (urls) {
        const activity = videoActivity.statesForJob(job.id);
        out.total = urls.length;
        out.offset = start;
        out.videos = urls.slice(start, start + MAX_VIDEOS_PER_JOB).map((url) => {
          const youtubeId = youtubeIdOf(url);
          let state = 'queued';
          if (youtubeId) {
            const own = activity.get(youtubeId);
            state = own === 'downloading' ? 'downloading' : own ? 'queued' : job.status === 'In Progress' ? 'finished' : 'queued';
          } else if (job.status === 'In Progress') {
            // Other platforms aren't tracked per video: saved during this job means done.
            const saved = downloadedByUrl.get(url);
            if (saved?.last_downloaded_at && new Date(saved.last_downloaded_at).getTime() >= (job.timeInitiated || 0)) state = 'done';
          }
          return describe(job, { url, youtubeId, state });
        });
      } else if (isChannelCheck) {
        const now = (current.jobId === job.id && current.channelName) || null;
        const rows = channels.map((channel) => channelById.get(channel.channel_id) || channel);
        const nowIndex = now ? rows.findIndex((row) => [row.uploader, row.title].includes(now)) : -1;
        out.channels = channels.map((channel, index) => {
          const row = rows[index];
          return {
            channelId: channel.channel_id,
            name: channelName(row) || channel.channel_id,
            platform: row.platform || 'youtube',
            state: nowIndex < 0 ? 'waiting' : index < nowIndex ? 'checked' : index === nowIndex ? 'checking' : 'waiting',
          };
        });
        if (job.status === 'In Progress') {
          out.videos = found.map((video) => describe(job, { youtubeId: video.youtubeId, url: video.video_url || null, state: 'done' }));
          if (current.jobId === job.id && current.youtubeId && !found.some((video) => video.youtubeId === current.youtubeId)) {
            out.videos.push(describe(job, { youtubeId: current.youtubeId, state: 'downloading' }));
          }
        }
        out.total = out.videos.length;
      }
      return out;
    }),
  };
  lookUpTitles(result.jobs.flatMap((job) => job.videos)
    .filter((video) => !video.title && video.id && video.platform === 'youtube')
    .map((video) => video.id));
  return result;
}

module.exports = { build, MAX_VIDEOS_PER_JOB, lookedUp };
