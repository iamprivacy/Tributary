// Pure decision logic for auto-retrying videos that failed with a transient
// HTTP 403 mid-download. googlevideo sometimes rejects an already-issued
// stream URL mid-transfer; yt-dlp's own --retries re-request the same
// rejected URL, so only a fresh yt-dlp run (fresh extraction) can recover.
// The finalizer consults this planner after partitioning results and
// enqueues a follow-up URL-list job for the retryable subset. No I/O here.
const { buildWatchUrl } = require('../constants/youtube');
const { BOT_CHECK_PATTERN } = require('../ytdlpBotCheck');

// Hard ceiling on retry attempts regardless of configuration, so a blocked IP
// isn't retried endlessly.
const MAX_AUTO_RETRY_COUNT = 3;
const DEFAULT_AUTO_RETRY_COUNT = 1;

const HTTP_403_PATTERN = /http error 403|403[:\s]+forbidden/i;

// Some videos can return "Video unavailable" only when authenticated
// cookies are used, while anonymous extraction succeeds through a different
// YouTube client. These are eligible for an anonymous retry.
const COOKIE_VIDEO_UNAVAILABLE_PATTERN =
  /^\s*(?:\[youtube\]\s+[^:]+:\s*)?Video unavailable\s*$/i;

// Fragment-based 403 failures surface the 403 only in WARNING lines; the final
// ERROR line just reports the data/fragment failure. When the run-level 403
// flag is set, treat these error shapes as 403-caused.
const DATA_DOWNLOAD_FAILURE_PATTERNS = [
  /unable to download video data/i,
  /fragment \S+ not found/i,
  /giving up after \d+ fragment retries/i,
];

// Job data may be the flat payload or a queued-job wrapper with the payload
// nested under .data (see downloadModule.getJobDataValue).
function readJobDataValue(jobData, key) {
  if (!jobData) return undefined;
  if (Object.prototype.hasOwnProperty.call(jobData, key)) return jobData[key];
  if (jobData.data && Object.prototype.hasOwnProperty.call(jobData.data, key)) {
    return jobData.data[key];
  }
  return undefined;
}

// 0 disables auto-retry.
function resolveRetryCount(configValue) {
  const parsed = Number(configValue);
  if (configValue === undefined || configValue === null || !Number.isFinite(parsed)) {
    return DEFAULT_AUTO_RETRY_COUNT;
  }
  return Math.min(Math.max(Math.trunc(parsed), 0), MAX_AUTO_RETRY_COUNT);
}

// Permanent skips (members-only, premiere, terminated channel) never reach
// failedVideosList, so they cannot match here.
function isTransient403Failure(failedVideo, { httpForbiddenDetected = false } = {}) {
  const error = String((failedVideo && failedVideo.error) || '');
  if (HTTP_403_PATTERN.test(error)) {
    return true;
  }
  if (httpForbiddenDetected) {
    return DATA_DOWNLOAD_FAILURE_PATTERNS.some((pattern) => pattern.test(error));
  }
  return false;
}

function isCookieVideoUnavailableFailure(
  failedVideo,
  { cookiesEnabled = false } = {}
) {
  if (!cookiesEnabled) return false;

  const error = String((failedVideo && failedVideo.error) || '');
  // The end anchor is deliberate: an appended sub-reason indicates a real
  // unavailability rather than the cookie-specific failure handled here.
  return COOKIE_VIDEO_UNAVAILABLE_PATTERN.test(error);
}

// Tributary: errors a signed-in try can fix. The age-gate wording follows
// yt-dlp's _is_agegated reasons; yt-dlp also adds a "Use --cookies" hint to
// every login-required error.
const COOKIE_NEEDED_PATTERNS = [
  /confirm your age|age-restricted|inappropriate for some users|age[- ]?verification/i,
  BOT_CHECK_PATTERN,
  /use --cookies/i,
];

function isCookieNeededFailure(failedVideo) {
  const error = String((failedVideo && failedVideo.error) || '');
  return COOKIE_NEEDED_PATTERNS.some((pattern) => pattern.test(error));
}

// Tributary: in "cookies only when needed" mode, a run without cookies hands
// the videos that need sign-in to one retry with cookies. It is a switch of
// mode, not a repeat try, so the auto-retry budget does not apply; a job that
// already used cookies, or is the anonymous retry, never asks again.
// membersOnlyIds are the members-only videos this run attempted (the filter
// lets them through only where the owner wants them). Returns
// { retryVideos } or null.
function canRetryWithCookies({
  sourceJobData = {},
  cookiesPassed = false,
  cookiesAvailable = false,
  wasTerminated = false,
} = {}) {
  return !cookiesPassed && cookiesAvailable && !wasTerminated
    && readJobDataValue(sourceJobData, 'cookieRetry') !== true
    && readJobDataValue(sourceJobData, 'anonymousRetry') !== true;
}

function planCookieRetry({ failedVideosList = [], membersOnlyIds = [], ...state } = {}) {
  if (!canRetryWithCookies(state)) return null;

  const byId = new Map();
  for (const video of failedVideosList || []) {
    if (video && video.youtubeId && isCookieNeededFailure(video)) {
      byId.set(video.youtubeId, video.url || buildWatchUrl(video.youtubeId));
    }
  }
  for (const id of membersOnlyIds || []) {
    if (id && !byId.has(id)) byId.set(id, buildWatchUrl(id));
  }
  if (byId.size === 0) return null;
  return {
    retryVideos: [...byId].map(([youtubeId, url]) => ({ youtubeId, url, cookieRetry: true })),
  };
}

// Decides whether (and for which videos) to enqueue an auto-retry job.
// botDetected means a retry can't help (cookies are required); sourceJobData
// carries the attempt counter. Returns { retryVideos, nextAttempt } or null.
function planAutoRetry({
  failedVideosList,
  httpForbiddenDetected = false,
  botDetected = false,
  wasTerminated = false,
  sourceJobData = {},
  maxAttempts,
  cookiesEnabled = false,
} = {}) {
  if (botDetected || wasTerminated) return null;
  if (!Array.isArray(failedVideosList) || failedVideosList.length === 0) return null;

  const budget = resolveRetryCount(maxAttempts);
  const attempt = Number(readJobDataValue(sourceJobData, 'autoRetryAttempt')) || 0;
  const sourceWasAnonymous = readJobDataValue(sourceJobData, 'anonymousRetry') === true;
  // A retry with cookies follows a run without them, so an anonymous retry
  // of its "Video unavailable" would only repeat that run.
  const sourceWasCookieRetry = readJobDataValue(sourceJobData, 'cookieRetry') === true;
  if (attempt >= budget) return null;

  const retryVideos = failedVideosList
    .filter((video) => video && video.youtubeId)
    .map((video) => {
      const cookieVideoUnavailable = isCookieVideoUnavailableFailure(
        video,
        { cookiesEnabled: cookiesEnabled && !sourceWasCookieRetry }
      );
      const transient403 = isTransient403Failure(video, { httpForbiddenDetected });

      return {
        video,
        retryable: cookieVideoUnavailable || transient403,
        anonymousRetry: cookieVideoUnavailable || (sourceWasAnonymous && transient403),
      };
    })
    .filter(({ retryable }) => retryable)
    .map(({ video, anonymousRetry }) => ({
      youtubeId: video.youtubeId,
      // Channel-sweep failures never enter the archive diff, so their url is
      // usually null; reconstruct it from the youtube id.
      url: video.url || buildWatchUrl(video.youtubeId),
      anonymousRetry,
      // A 403 retry of a retry with cookies keeps the cookies.
      ...(sourceWasCookieRetry ? { cookieRetry: true } : {}),
    }));

  if (retryVideos.length === 0) return null;

  return { retryVideos, nextAttempt: attempt + 1 };
}

module.exports = {
  planAutoRetry,
  planCookieRetry,
  canRetryWithCookies,
  isCookieNeededFailure,
  isTransient403Failure,
  isCookieVideoUnavailableFailure,
  resolveRetryCount,
  readJobDataValue,
  MAX_AUTO_RETRY_COUNT,
  DEFAULT_AUTO_RETRY_COUNT,
};
