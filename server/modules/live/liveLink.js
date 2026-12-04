// What a link check answers for a stream that is live or not started yet:
// yt-dlp would skip it, so it never becomes a download.
const LIVE_ERROR = 'This is a live stream, not a saved video. Live recording is a separate feature.';

/**
 * @param {string|null|undefined} liveStatus - yt-dlp's live_status
 * @returns {Object|null} the refusal, or null for a saved video. isLive marks a
 *   stream that can be recorded now (an upcoming one cannot).
 */
function liveRefusal(liveStatus) {
  if (liveStatus !== 'is_live' && liveStatus !== 'is_upcoming') return null;
  const refusal = { isValidUrl: false, error: LIVE_ERROR, errorCode: 'LIVE_STREAM' };
  if (liveStatus === 'is_live') refusal.isLive = true;
  return refusal;
}

module.exports = { liveRefusal };
