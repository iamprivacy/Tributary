// Plex TV show naming: a channel is a show, the upload year its season and
// each upload an episode numbered from its upload time, e.g. S2026E11271230
// (MMDD plus the UTC upload time HHMM: 27 November, 12:30 UTC). Two uploads
// in the same minute take the next free number. Uploads known only by day
// start at 2400, after the day's timed episodes. The number is assigned at
// the first download and stored on videos.plex_episode, so a re-download
// keeps its file name and Plex its watch state. Older files keep their
// six-digit numbers (MMDD plus a 15-minute slot); both styles are read.
const fs = require('fs');
const { sanitizeNameLikeYtDlp } = require('../filesystem/sanitizer');

// The day's part after MMDD: HHMM, four digits.
const INDEX_DIGITS = 4;
const UNTIMED_START = 2400;
const EPISODE_IN_NAME = / - (S\d{4}E\d{6,}) - /;
const ID_IN_NAME = /\[([^[\]]+)\]/g;

// The longest name one folder entry may have on ext4, btrfs and XFS, in bytes.
const MAX_NAME_BYTES = 255;
// Kept for the extension and what yt-dlp adds while downloading
// (name.f137.mp4.part-Frag1234.part).
const EXT_SLACK_BYTES = 32;
// Kept for characters a sanitizer widens after the title is cut.
const SANITIZE_MARGIN_BYTES = 16;
const MAX_TITLE_BYTES = 150;
// Past this the show name in the file name is cut instead (never the folder).
const MIN_TITLE_BYTES = 20;

const pad2 = (n) => String(n).padStart(2, '0');
const pad4 = (n) => String(n).padStart(INDEX_DIGITS, '0');

function validTimestamp(timestamp) {
  return Number.isFinite(timestamp) && timestamp >= 0;
}

/** The UTC day (a Date at 00:00 UTC) a video is numbered under; timestamp wins. */
function dayOf({ timestamp, upload_date: uploadDate } = {}) {
  let day = null;
  if (validTimestamp(timestamp)) {
    day = new Date(timestamp * 1000);
  } else if (/^\d{8}$/.test(String(uploadDate || ''))) {
    const s = String(uploadDate);
    day = new Date(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))));
  }
  if (!day || Number.isNaN(day.getTime())) day = new Date();
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
}

/** The season and month-day part of an episode, e.g. S2026E1005. */
function prefixFor(day) {
  return `S${day.getUTCFullYear()}E${pad2(day.getUTCMonth() + 1)}${pad2(day.getUTCDate())}`;
}

/** The UTC time of day as a number read as HHMM, e.g. 1230 for 12:30. */
function timeOfDay(date) {
  return date.getUTCHours() * 100 + date.getUTCMinutes();
}

/** {video id: episode} for the files already in a Season folder. */
function episodesOnDisk(seasonDir) {
  let names = [];
  try {
    names = fs.readdirSync(seasonDir);
  } catch {
    return {};
  }
  const found = {};
  for (const name of names) {
    const episode = EPISODE_IN_NAME.exec(name);
    const ids = [...name.matchAll(ID_IN_NAME)];
    if (episode && ids.length > 0) {
      const id = ids[ids.length - 1][1];
      if (!(id in found)) found[id] = episode[1];
    }
  }
  return found;
}

/**
 * The first free index from start up to 9999, else the nearest free one
 * below: a fifth digit would sort after every later day.
 */
function firstFree(prefix, start, taken) {
  const limit = 10 ** INDEX_DIGITS;
  for (let i = start; i < limit; i += 1) {
    if (!taken.has(`${prefix}${pad4(i)}`)) return `${prefix}${pad4(i)}`;
  }
  for (let i = Math.min(start, limit) - 1; i >= 0; i -= 1) {
    if (!taken.has(`${prefix}${pad4(i)}`)) return `${prefix}${pad4(i)}`;
  }
  let index = limit;
  while (taken.has(`${prefix}${index}`)) index += 1;
  return `${prefix}${index}`;
}

/**
 * The episode for a video downloaded for the first time. A file of the same
 * id already in the Season folder gives its number back. takenFromDb holds
 * the episodes of the rows stored in that folder (deleted rows included).
 */
function assignEpisode({ id, timestamp, upload_date: uploadDate, seasonDir, takenFromDb = [] }) {
  const onDisk = episodesOnDisk(seasonDir);
  if (onDisk[id]) return onDisk[id];

  const prefix = prefixFor(dayOf({ timestamp, upload_date: uploadDate }));
  // Older six-digit numbers of the same day never clash with four-digit times
  const taken = new Set(
    [...takenFromDb, ...Object.values(onDisk)]
      .filter((ep) => ep && ep.startsWith(prefix) && ep.length === prefix.length + INDEX_DIGITS)
  );
  const start = validTimestamp(timestamp)
    ? timeOfDay(new Date(timestamp * 1000))
    : Math.max(UNTIMED_START, ...[...taken].map((ep) => Number(ep.slice(prefix.length)) + 1));
  return firstFree(prefix, start, taken);
}

/** The season (upload year) of an episode, e.g. '2026' for S2026E11271230. */
function seasonOf(episode) {
  return episode ? episode.slice(1, 5) : null;
}

function seasonFolder(episode) {
  return `Season ${seasonOf(episode)}`;
}

/** text cut to at most limit bytes of UTF-8, never inside a code point. */
function cutBytes(text, limit) {
  let out = '';
  let used = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch);
    if (used + size > limit) break;
    out += ch;
    used += size;
  }
  return out;
}

/**
 * An episode's file name without extension:
 * "<Show> - S2026E11271230 - <Title> [<id>]". The title gets what 255 bytes
 * leave after the rest and the slack, at most MAX_TITLE_BYTES; a show name so
 * long the title would get under MIN_TITLE_BYTES is cut here instead.
 */
function episodeStem(showName, episode, title, id) {
  let show = sanitizeNameLikeYtDlp(showName);
  const fixed = Buffer.byteLength(` - ${episode} -  [].`) + Buffer.byteLength(id);
  const room = MAX_NAME_BYTES - EXT_SLACK_BYTES - SANITIZE_MARGIN_BYTES - fixed;
  let titleBytes = Math.min(MAX_TITLE_BYTES, room - Buffer.byteLength(show));
  if (titleBytes < MIN_TITLE_BYTES) {
    titleBytes = MIN_TITLE_BYTES;
    show = cutBytes(show, room - MIN_TITLE_BYTES).replace(/[. ]+$/, '') || 'unknown';
  }
  const name = cutBytes(sanitizeNameLikeYtDlp(title || id), titleBytes);
  return `${show} - ${episode} - ${name} [${id}]`;
}

module.exports = {
  EPISODE_IN_NAME,
  MIN_TITLE_BYTES,
  MAX_TITLE_BYTES,
  cutBytes,
  dayOf,
  prefixFor,
  timeOfDay,
  episodesOnDisk,
  firstFree,
  assignEpisode,
  seasonOf,
  seasonFolder,
  episodeStem,
};
