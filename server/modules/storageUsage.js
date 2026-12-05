const logger = require('../logger');

// Bytes a video row occupies on disk: its video file plus any MP3 copy.
// Audio-only downloads have a NULL file_size, so both columns count.
const STORED_BYTES_SQL = '(COALESCE(videos.file_size, 0) + COALESCE(videos.audio_file_size, 0))';

// Read side of "how much space do Tributary's downloads use", measured from the
// sizes recorded at download time and corrected by the nightly rescan rather
// than by walking the output directory, which is slow on network and cloud
// mounts. Sidecar files (thumbnails, .info.json, NFO, subtitles) are not counted.
class StorageUsage {
  /**
   * Total bytes of every downloaded video not marked removed.
   * Errors propagate so callers choose whether to fail open or closed.
   * @returns {Promise<number>}
   */
  async getDownloadedBytes() {
    const { Sequelize, sequelize } = require('../db.js');

    try {
      const rows = await sequelize.query(
        `SELECT COALESCE(SUM(${STORED_BYTES_SQL}), 0) AS "totalBytes"
         FROM videos
         WHERE videos.removed = 0`,
        { type: Sequelize.QueryTypes.SELECT }
      );
      const total = Number(rows && rows[0] ? rows[0].totalBytes : 0);
      return Number.isFinite(total) ? total : 0;
    } catch (error) {
      logger.error({ err: error }, 'Error summing downloaded video sizes');
      throw error;
    }
  }

  /**
   * One channel's downloads on disk by kind, largest first, leaving out kinds it has none of.
   * Video files count under their tab (videos, shorts, streams, clips); MP3 files, including
   * audio-only downloads, count as mp3; ranges saved on the Clips page count as saved_clips.
   * @param {string} channelId
   * @returns {Promise<{totalBytes: number, kinds: Array<{key: string, bytes: number, files: number}>}>}
   */
  async getChannelBreakdown(channelId) {
    const breakdowns = await this.getChannelBreakdowns([channelId]);
    return breakdowns.get(channelId) || { totalBytes: 0, kinds: [] };
  }

  /**
   * getChannelBreakdown for many channels in three queries, for the channel list.
   * A channel with nothing on disk is left out of the map.
   * @param {string[]} channelIds
   * @returns {Promise<Map<string, {totalBytes: number, kinds: Array<{key: string, bytes: number, files: number}>}>>}
   */
  async getChannelBreakdowns(channelIds) {
    const result = new Map();
    const ids = [...new Set((channelIds || []).filter(Boolean))];
    if (ids.length === 0) return result;

    const { Sequelize, sequelize } = require('../db.js');
    const select = (sql) => sequelize.query(sql, {
      replacements: { channelIds: ids },
      type: Sequelize.QueryTypes.SELECT,
    });

    const [videoRows, mp3Rows, clipRows] = await Promise.all([
      select(`SELECT videos.channel_id AS channel_id, videos.media_type AS kind, COUNT(*) AS files, SUM(videos.file_size) AS bytes
              FROM videos
              WHERE videos.channel_id IN (:channelIds) AND videos.removed = 0 AND videos.file_size > 0
              GROUP BY videos.channel_id, videos.media_type`),
      select(`SELECT videos.channel_id AS channel_id, COUNT(*) AS files, SUM(videos.audio_file_size) AS bytes
              FROM videos
              WHERE videos.channel_id IN (:channelIds) AND videos.removed = 0 AND videos.audio_file_size > 0
              GROUP BY videos.channel_id`),
      select(`SELECT clips.channel_id AS channel_id, COUNT(*) AS files, SUM(clips.file_size) AS bytes
              FROM clips
              WHERE clips.channel_id IN (:channelIds) AND clips.status = 'ready' AND clips.file_size > 0
              GROUP BY clips.channel_id`),
    ]);

    const totals = new Map();
    const add = (key, row) => {
      const bytes = Number(row && row.bytes) || 0;
      const files = Number(row && row.files) || 0;
      if (bytes <= 0 || !row.channel_id) return;
      if (!totals.has(row.channel_id)) totals.set(row.channel_id, new Map());
      const byKind = totals.get(row.channel_id);
      const current = byKind.get(key) || { key, bytes: 0, files: 0 };
      byKind.set(key, { key, bytes: current.bytes + bytes, files: current.files + files });
    };
    // A media type no tab knows counts with the videos.
    videoRows.forEach((row) => add(TAB_FOR_MEDIA_TYPE[row.kind] || 'videos', row));
    mp3Rows.forEach((row) => add('mp3', row));
    clipRows.forEach((row) => add('saved_clips', row));

    for (const [channelId, byKind] of totals) {
      const kinds = [...byKind.values()].sort((a, b) => b.bytes - a.bytes);
      result.set(channelId, { totalBytes: kinds.reduce((sum, kind) => sum + kind.bytes, 0), kinds });
    }
    return result;
  }
}

const TAB_FOR_MEDIA_TYPE = { video: 'videos', short: 'shorts', livestream: 'streams', clip: 'clips' };

module.exports = new StorageUsage();
module.exports.STORED_BYTES_SQL = STORED_BYTES_SQL;
