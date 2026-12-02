// The option "Shrink downloads that come only in a larger size" (off by default).
// Kick clips, Odysee and BitChute offer one format, so the resolution setting
// cannot cap them in yt-dlp. With the option on, a finished download from
// another platform that is taller than the chosen resolution is re-encoded to
// it by helper/clipcut.py (the exact cut's encoder: the graphics chip when
// hardware encoding is on and works, else the CPU). YouTube is never touched.
const path = require('path');
const configModule = require('../configModule');
const logger = require('../../logger');
const recorderProcess = require('../live/recorderProcess');
const platforms = require('./index');

/**
 * The height yt-dlp's format string caps a download at, which is the
 * resolution chosen for it (a channel's, a dialog's or the global one).
 * @param {string[]} args - yt-dlp's arguments
 * @returns {number|null}
 */
function heightCap(args) {
  const index = Array.isArray(args) ? args.indexOf('-f') : -1;
  const match = index === -1 ? null : /\[height<=(\d+)\]/.exec(String(args[index + 1]));
  return match ? Number(match[1]) : null;
}

/**
 * Re-encodes the finished download at videoPath down to the chosen resolution
 * when the option is on, the video is another platform's and is taller. A
 * failed re-encode keeps the original file and only logs a warning.
 * @param {string} videoPath
 * @param {Object} info - yt-dlp's info.json of the video
 * @param {Object} [options]
 * @param {number|string} [options.cap] - The chosen height (the post-processor gets it from the download's environment)
 * @returns {Promise<boolean>} whether the file was re-encoded
 */
async function shrinkIfAsked(videoPath, info, { cap } = {}) {
  const config = configModule.getConfig() || {};
  if (config.shrinkLargeDownloads !== true || !platforms.platformForUrl(info && info.webpage_url)) return false;
  if (path.extname(videoPath).toLowerCase() !== '.mp4') return false;
  const height = Number(cap) || Number(config.preferredResolution);
  // No height in info.json (BitChute): clipcut.py reads the file's own and leaves a small one alone
  const known = Number(info.height);
  if (!(height >= 2) || (known > 0 && known <= height)) return false;

  const args = ['shrink', videoPath, String(height), ...(config.hardwareEncoding === true ? ['--hardware'] : [])];
  try {
    const { code, exit } = await recorderProcess.start(args, { script: 'clipcut.py' }).done;
    if (code !== 0 || !exit || exit.error) {
      throw new Error((exit && exit.error) || `clipcut.py exited with ${code}`);
    }
    if (exit.hardwareFallback) {
      logger.warn({ videoId: info.id, error: String(exit.hardwareFallback).slice(-300) },
        'Hardware encoding was asked for but not used; the download was shrunk on the CPU instead');
    }
    if (exit.changed) logger.info({ videoId: info.id, height: exit.height, was: info.height }, 'Shrunk a download to the chosen resolution');
    return exit.changed === true;
  } catch (err) {
    logger.warn({ err, videoId: info.id }, 'Could not shrink a download, keeping the original file');
    return false;
  }
}

module.exports = { heightCap, shrinkIfAsked };
