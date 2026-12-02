// The first word of a yt-dlp download archive line is the extractor's key in
// lower case. YouTube writes "youtube <id>"; the other platforms' videos and
// clips are recorded under these keys. Ids from different platforms do not
// collide, so archive readers match any of them. No requires: archiveModule
// loads this.
const ARCHIVE_PREFIXES = new Set([
  'youtube',
  'rumble',
  'rumbleembed',
  'twitch',
  'twitchvod',
  'twitchclips',
  'twitchstream',
  'kick',
  'kickvod',
  'kickclip',
  'lbry',
  'bitchute',
]);

// A single link from any other site yt-dlp supports (dailymotion, vimeo, ...) is
// written under that site's key as well, so any key-shaped word counts.
const EXTRACTOR_KEY = /^[a-z][a-z0-9]*$/;

function isArchivePrefix(prefix) {
  return ARCHIVE_PREFIXES.has(prefix) || EXTRACTOR_KEY.test(prefix);
}

module.exports = { ARCHIVE_PREFIXES, isArchivePrefix };
