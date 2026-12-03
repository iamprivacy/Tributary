const express = require('express');
const { createRateLimiter } = require('../middleware/rateLimiter');
const { BOT_CHECK_CODE } = require('../modules/ytdlpBotCheck');

const MAX_QUERY_LENGTH = 200;
const DEFAULT_COUNT = 25;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

const searchLimiter = createRateLimiter({
  max: 10,
  error: 'Too many search requests, please try again later',
});

function validate(body, ALLOWED_COUNTS) {
  if (!body || typeof body.query !== 'string') {
    return { error: 'query is required' };
  }
  const query = body.query.trim();
  if (query.length === 0) return { error: 'query must not be empty' };
  if (query.length > MAX_QUERY_LENGTH) return { error: `query must be at most ${MAX_QUERY_LENGTH} characters` };
  if (CONTROL_CHAR_REGEX.test(query)) return { error: 'query contains invalid characters' };

  const count = body.count === undefined ? DEFAULT_COUNT : body.count;
  if (!ALLOWED_COUNTS.includes(count)) {
    return { error: `count must be one of ${ALLOWED_COUNTS.join(', ')}` };
  }
  return { query, count };
}

function createChannelSearchRoutes({ verifyToken, channelSearchModule }) {
  const router = express.Router();

  /**
   * @swagger
   * /api/channels/search:
   *   post:
   *     summary: Search YouTube, Rumble, Twitch, Kick, Odysee and BitChute for channels by free text
   *     description: Search YouTube for channels via the YouTube Data API (when a key is configured) with a yt-dlp fallback, and the other sites through the platform helper (up to 10 each), all at once. Results from every site are mixed: names or handles that are exactly the query first, then each site's best result, then each site's second, and so on (YouTube first among equals, then Rumble, Twitch, Kick, Odysee, BitChute). Nothing is persisted. A site that could not be searched is named in `errors`; the search fails only when every site fails. Each result includes a `subscribed` flag reflecting whether an enabled Channel row with that channel_id exists locally. `videoCount` is only populated on the YouTube API path; the yt-dlp fallback returns null for it.
   *     tags: [Channels]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - query
   *             properties:
   *               query:
   *                 type: string
   *                 minLength: 1
   *                 maxLength: 200
   *                 description: Search text. Trimmed; control characters rejected.
   *                 example: "Minecraft"
   *               count:
   *                 type: integer
   *                 enum: [10, 25, 50, 100]
   *                 default: 25
   *                 description: Number of results to fetch from YouTube (other sites give at most 10).
   *     responses:
   *       200:
   *         description: Search results
   *         content:
   *           application/json:
   *             schema:
   *               type: object
   *               properties:
   *                 results:
   *                   type: array
   *                   items:
   *                     type: object
   *                     properties:
   *                       channelId: { type: string }
   *                       name: { type: string }
   *                       handle: { type: string, nullable: true, example: "@minecraft" }
   *                       url: { type: string, example: "https://www.youtube.com/channel/UC1sELGmy5jp5fQUugmuYlXQ" }
   *                       thumbnailUrl: { type: string, nullable: true }
   *                       subscriberCount: { type: integer, nullable: true }
   *                       videoCount: { type: integer, nullable: true }
   *                       description: { type: string, nullable: true }
   *                       subscribed: { type: boolean }
   *                       platform: { type: string, enum: [youtube, rumble, twitch, kick, odysee, bitchute] }
   *                 errors:
   *                   type: object
   *                   description: Sites that could not be searched, with why.
   *                   additionalProperties: { type: string }
   *                   example: { kick: "Could not reach Kick" }
   *       400:
   *         description: Invalid query or count
   *       429:
   *         description: Rate limit exceeded (max 10 requests per minute)
   *       499:
   *         description: Client closed the request before search completed
   *       502:
   *         description: Search failed (yt-dlp or API error). When YouTube answered with its bot check, `error` explains it and `errorCode` is COOKIES_REQUIRED.
   *       504:
   *         description: Search timed out (60s server-side limit)
   */
  router.post('/api/channels/search', verifyToken, searchLimiter, async (req, res) => {
    const validation = validate(req.body, channelSearchModule.ALLOWED_COUNTS);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }

    const controller = new AbortController();
    // res 'close' with writableEnded=false is the only reliable disconnect signal;
    // req 'close' also fires on normal completion once the body is consumed (Node >= 16).
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const { results, errors } = await channelSearchModule.searchAllSites(
        validation.query,
        validation.count,
        { signal: controller.signal }
      );
      if (res.headersSent) return;
      res.json({ results, errors });
    } catch (err) {
      if (res.headersSent) return;
      if (err instanceof channelSearchModule.SearchCanceledError) {
        return res.status(499).json({ error: 'Search canceled' });
      }
      if (err instanceof channelSearchModule.SearchTimeoutError) {
        return res.status(504).json({ error: 'Search timed out' });
      }
      req.log.error({ err, query: validation.query }, 'channel search failed');
      if (err.code === BOT_CHECK_CODE) {
        return res.status(502).json({ error: err.message, errorCode: BOT_CHECK_CODE });
      }
      return res.status(502).json({ error: 'Search failed' });
    }
  });

  return router;
}

module.exports = createChannelSearchRoutes;
