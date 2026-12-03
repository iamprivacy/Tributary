/* eslint-env jest */

const {
  planAutoRetry,
  planCookieRetry,
  isCookieNeededFailure,
  isTransient403Failure,
  isCookieVideoUnavailableFailure,
  resolveRetryCount,
  MAX_AUTO_RETRY_COUNT,
  DEFAULT_AUTO_RETRY_COUNT,
} = require('../transient403RetryPlanner');

const failedVideo = (overrides = {}) => ({
  youtubeId: 'abc123def45',
  title: 'Some Video',
  channel: 'Some Channel',
  error: 'unable to download video data: HTTP Error 403: Forbidden',
  url: null,
  ...overrides,
});

describe('transient403RetryPlanner', () => {
  describe('isTransient403Failure', () => {
    it('matches the classic mid-stream data 403 error', () => {
      expect(isTransient403Failure(failedVideo())).toBe(true);
    });

    it('matches the alternate "403: Forbidden" format case-insensitively', () => {
      expect(isTransient403Failure(failedVideo({ error: 'HTTP ERROR 403: FORBIDDEN' }))).toBe(true);
      expect(isTransient403Failure(failedVideo({ error: 'Request returned 403: forbidden' }))).toBe(true);
    });

    it('matches fragment failures only when the run-level 403 flag is set', () => {
      const fragmentError = failedVideo({ error: 'fragment 3 not found, unable to continue' });
      expect(isTransient403Failure(fragmentError, { httpForbiddenDetected: true })).toBe(true);
      expect(isTransient403Failure(fragmentError, { httpForbiddenDetected: false })).toBe(false);
    });

    it('matches "giving up after N fragment retries" when the run-level 403 flag is set', () => {
      const givingUp = failedVideo({ error: 'Giving up after 10 fragment retries' });
      expect(isTransient403Failure(givingUp, { httpForbiddenDetected: true })).toBe(true);
      expect(isTransient403Failure(givingUp, { httpForbiddenDetected: false })).toBe(false);
    });

    it('does not match unrelated failures even when the run-level 403 flag is set', () => {
      const unrelated = failedVideo({ error: 'Media file not found or incomplete' });
      expect(isTransient403Failure(unrelated, { httpForbiddenDetected: true })).toBe(false);
      expect(isTransient403Failure(failedVideo({ error: 'Video unavailable' }))).toBe(false);
    });

    it('handles a missing error message', () => {
      expect(isTransient403Failure(failedVideo({ error: undefined }))).toBe(false);
      expect(isTransient403Failure(undefined)).toBe(false);
    });
  });

  describe('isCookieVideoUnavailableFailure', () => {
    it('matches Video unavailable only when cookies are enabled', () => {
      const unavailable = failedVideo({ error: 'Video unavailable' });

      expect(isCookieVideoUnavailableFailure(
        unavailable,
        { cookiesEnabled: true }
      )).toBe(true);

      expect(isCookieVideoUnavailableFailure(
        unavailable,
        { cookiesEnabled: false }
      )).toBe(false);
    });

    it('matches the yt-dlp prefixed Video unavailable format', () => {
      const unavailable = failedVideo({
        error: '[youtube] abc123def45: Video unavailable',
      });

      expect(isCookieVideoUnavailableFailure(
        unavailable,
        { cookiesEnabled: true }
      )).toBe(true);
    });

    it('does not match Video unavailable with a genuine sub-reason', () => {
      const unavailable = failedVideo({
        error: 'Video unavailable. This video is private',
      });

      expect(isCookieVideoUnavailableFailure(
        unavailable,
        { cookiesEnabled: true }
      )).toBe(false);
    });

    it('does not classify unrelated failures as cookie-specific', () => {
      expect(isCookieVideoUnavailableFailure(
        failedVideo({ error: 'Postprocessing failed' }),
        { cookiesEnabled: true }
      )).toBe(false);

      expect(isCookieVideoUnavailableFailure(
        undefined,
        { cookiesEnabled: true }
      )).toBe(false);
    });
  });

  describe('resolveRetryCount', () => {
    it('falls back to the default when the config value is missing or invalid', () => {
      expect(resolveRetryCount(undefined)).toBe(DEFAULT_AUTO_RETRY_COUNT);
      expect(resolveRetryCount(null)).toBe(DEFAULT_AUTO_RETRY_COUNT);
      expect(resolveRetryCount('not-a-number')).toBe(DEFAULT_AUTO_RETRY_COUNT);
    });

    it('clamps to the hard ceiling and floor', () => {
      expect(resolveRetryCount(10)).toBe(MAX_AUTO_RETRY_COUNT);
      expect(resolveRetryCount(-1)).toBe(0);
      expect(resolveRetryCount(0)).toBe(0);
      expect(resolveRetryCount(2)).toBe(2);
    });
  });

  describe('planAutoRetry', () => {
    it('returns the 403 failures with reconstructed URLs and attempt 1', () => {
      const plan = planAutoRetry({ failedVideosList: [failedVideo()] });

      expect(plan).toEqual({
        retryVideos: [{
          youtubeId: 'abc123def45',
          url: 'https://www.youtube.com/watch?v=abc123def45',
          anonymousRetry: false,
        }],
        nextAttempt: 1,
      });
    });

    it('keeps the recorded URL when the failure already has one', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo({ url: 'https://youtu.be/abc123def45' })],
      });

      expect(plan.retryVideos[0].url).toBe('https://youtu.be/abc123def45');
    });

    it('filters non-403 failures out of the retry set', () => {
      const plan = planAutoRetry({
        failedVideosList: [
          failedVideo(),
          failedVideo({ youtubeId: 'other1234567', error: 'Postprocessing failed' }),
        ],
      });

      expect(plan.retryVideos).toHaveLength(1);
      expect(plan.retryVideos[0].youtubeId).toBe('abc123def45');
    });

    it('returns null when no failure matches the 403 signature', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo({ error: 'Postprocessing failed' })],
      });

      expect(plan).toBeNull();
    });

    it('marks cookie-specific Video unavailable failures for anonymous retry', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo({ error: 'Video unavailable' })],
        cookiesEnabled: true,
      });

      expect(plan).toEqual({
        retryVideos: [{
          youtubeId: 'abc123def45',
          url: 'https://www.youtube.com/watch?v=abc123def45',
          anonymousRetry: true,
        }],
        nextAttempt: 1,
      });
    });

    it('does not retry Video unavailable anonymously when cookies are not enabled', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo({ error: 'Video unavailable' })],
        cookiesEnabled: false,
      });

      expect(plan).toBeNull();
    });

    it('keeps ordinary 403 retries authenticated when cookies are enabled', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo()],
        cookiesEnabled: true,
      });

      expect(plan.retryVideos[0].anonymousRetry).toBe(false);
    });

    it('keeps subsequent 403 retries anonymous when the source job was anonymous', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo()],
        sourceJobData: {
          autoRetryAttempt: 1,
          anonymousRetry: true,
        },
        maxAttempts: 3,
        cookiesEnabled: false,
      });

      expect(plan).toEqual({
        retryVideos: [{
          youtubeId: 'abc123def45',
          url: 'https://www.youtube.com/watch?v=abc123def45',
          anonymousRetry: true,
        }],
        nextAttempt: 2,
      });
    });

    it('does not retry bare Video unavailable again when the source job was anonymous', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo({ error: 'Video unavailable' })],
        sourceJobData: {
          autoRetryAttempt: 1,
          anonymousRetry: true,
        },
        maxAttempts: 3,
        cookiesEnabled: false,
      });

      expect(plan).toBeNull();
    });

    it('returns null when bot detection fired', () => {
      expect(planAutoRetry({ failedVideosList: [failedVideo()], botDetected: true })).toBeNull();
    });

    it('returns null when the job was terminated', () => {
      expect(planAutoRetry({ failedVideosList: [failedVideo()], wasTerminated: true })).toBeNull();
    });

    it('returns null when there are no failures', () => {
      expect(planAutoRetry({ failedVideosList: [] })).toBeNull();
      expect(planAutoRetry({})).toBeNull();
    });

    it('returns null when auto-retry is disabled via maxAttempts 0', () => {
      expect(planAutoRetry({ failedVideosList: [failedVideo()], maxAttempts: 0 })).toBeNull();
    });

    it('stops once the attempt budget is spent', () => {
      const sourceJobData = { autoRetryAttempt: 1 };

      expect(planAutoRetry({ failedVideosList: [failedVideo()], sourceJobData })).toBeNull();
      expect(planAutoRetry({ failedVideosList: [failedVideo()], sourceJobData, maxAttempts: 2 }))
        .toEqual(expect.objectContaining({ nextAttempt: 2 }));
    });

    it('never exceeds the hard ceiling even with an oversized maxAttempts', () => {
      const sourceJobData = { autoRetryAttempt: MAX_AUTO_RETRY_COUNT };

      expect(planAutoRetry({ failedVideosList: [failedVideo()], sourceJobData, maxAttempts: 99 })).toBeNull();
    });

    it('reads the attempt counter from nested queued-job data', () => {
      const sourceJobData = { data: { autoRetryAttempt: 1 } };

      expect(planAutoRetry({ failedVideosList: [failedVideo()], sourceJobData })).toBeNull();
    });

    it('retries fragment failures when the run-level 403 flag is set', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo({ error: 'Giving up after 5 fragment retries' })],
        httpForbiddenDetected: true,
      });

      expect(plan).not.toBeNull();
    });
  });

  // Tributary: cookies only when a video needs them
  describe('isCookieNeededFailure', () => {
    it.each([
      'Sign in to confirm your age. This video may be inappropriate for some users. Use --cookies-from-browser or --cookies for the authentication.',
      '[youtube] abc123def45: This video is age-restricted and YouTube is requiring account age-verification',
      '[youtube] abc123def45: Sign in to confirm you’re not a bot. Use --cookies-from-browser or --cookies for the authentication.',
      'Private video. Sign in if you\'ve been granted access to this video. Use --cookies-from-browser or --cookies for the authentication.',
    ])('matches %s', (error) => {
      expect(isCookieNeededFailure(failedVideo({ error }))).toBe(true);
    });

    it.each([
      'unable to download video data: HTTP Error 403: Forbidden',
      '[youtube] abc123def45: Video unavailable',
      'Video unavailable. This video has been removed by the uploader',
    ])('does not match %s', (error) => {
      expect(isCookieNeededFailure(failedVideo({ error }))).toBe(false);
    });
  });

  describe('planCookieRetry', () => {
    const ageGated = failedVideo({ error: 'Sign in to confirm your age' });
    const state = { cookiesPassed: false, cookiesAvailable: true };

    it('retries videos that need sign-in, and wanted members-only ones, with cookies', () => {
      const plan = planCookieRetry({
        ...state,
        failedVideosList: [ageGated, failedVideo({ youtubeId: 'other403vid' })],
        membersOnlyIds: ['membersvid1'],
      });
      expect(plan.retryVideos).toEqual([
        { youtubeId: 'abc123def45', url: 'https://www.youtube.com/watch?v=abc123def45', cookieRetry: true },
        { youtubeId: 'membersvid1', url: 'https://www.youtube.com/watch?v=membersvid1', cookieRetry: true },
      ]);
    });

    it('ignores the auto-retry budget', () => {
      expect(planCookieRetry({ ...state, failedVideosList: [ageGated], sourceJobData: { autoRetryAttempt: 3 } }))
        .not.toBeNull();
    });

    it.each([
      ['the run sent cookies', { cookiesPassed: true }],
      ['no cookies are configured', { cookiesAvailable: false }],
      ['the job was stopped', { wasTerminated: true }],
      ['the job is already the retry with cookies', { sourceJobData: { cookieRetry: true } }],
      ['the job is the anonymous retry', { sourceJobData: { data: { anonymousRetry: true } } }],
    ])('plans nothing when %s', (_name, overrides) => {
      expect(planCookieRetry({ ...state, failedVideosList: [ageGated], ...overrides })).toBeNull();
    });

    it('keeps a 403 retry of the retry with cookies on cookies, and never sends it back anonymous', () => {
      const plan = planAutoRetry({
        failedVideosList: [failedVideo(), failedVideo({ youtubeId: 'unavailabl1', error: 'Video unavailable' })],
        sourceJobData: { cookieRetry: true },
        cookiesEnabled: true,
        maxAttempts: 1,
      });
      expect(plan.retryVideos).toEqual([
        { youtubeId: 'abc123def45', url: 'https://www.youtube.com/watch?v=abc123def45', anonymousRetry: false, cookieRetry: true },
      ]);
    });
  });
});
