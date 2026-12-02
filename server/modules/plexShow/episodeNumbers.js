// Plex TV show naming: a channel is a show, the upload year its season and
// each upload an episode numbered from its upload time, e.g. S2026E100501
// (MMDD plus a day index). The index is the 15-minute slot of the UTC upload
// time (01 to 96), moving to the next free number when two uploads share a
// slot. Uploads known only by day go after the day's timed episodes. The
// number is assigned at the first download and stored on videos.plex_episode,
// so a re-download keeps its file name and Plex its watch state.
const fs = require('fs');
const { sanitizeNameLikeYtDlp } = require('../filesystem/sanitizer');

const SLOT_MINUTES = 15;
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

/** The 15-minute slot of the UTC day (1 to 96) a time falls in. */
function timeSlot(date) {
  return Math.floor((date.getUTCHours() * 60 + date.getUTCMinutes()) / SLOT_MINUTES) + 1;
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
 * The first free index from start up to 99, else the nearest free one below:
 * a third digit would sort after every later day.
 */
function firstFree(prefix, start, taken) {
  const candidates = [];
  for (let i = start; i < 100; i += 1) candidates.push(i);
  for (let i = Math.min(start, 100) - 1; i > 0; i -= 1) candidates.push(i);
  for (const index of candidates) {
    const episode = `${prefix}${pad2(index)}`;
    if (!taken.has(episode)) return episode;
  }
  let index = start;
  while (taken.has(`${prefix}${pad2(index)}`)) index += 1;
  return `${prefix}${pad2(index)}`;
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
  const taken = new Set(
    [...takenFromDb, ...Object.values(onDisk)].filter((ep) => ep && ep.startsWith(prefix))
  );
  const start = validTimestamp(timestamp)
    ? timeSlot(new Date(timestamp * 1000))
    : Math.max(0, ...[...taken].map((ep) => Number(ep.slice(prefix.length)))) + 1;
  return firstFree(prefix, start, taken);
}

/** The season (upload year) of an episode, e.g. '2026' for S2026E100502. */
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
 * "<Show> - S2026E100501 - <Title> [<id>]". The title gets what 255 bytes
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
  SLOT_MINUTES,
  EPISODE_IN_NAME,
  MIN_TITLE_BYTES,
  MAX_TITLE_BYTES,
  cutBytes,
  dayOf,
  prefixFor,
  timeSlot,
  episodesOnDisk,
  firstFree,
  assignEpisode,
  seasonOf,
  seasonFolder,
  episodeStem,
};
