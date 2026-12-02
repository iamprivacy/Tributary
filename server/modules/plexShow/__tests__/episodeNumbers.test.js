/* eslint-env jest */

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  EPISODE_IN_NAME,
  MIN_TITLE_BYTES,
  dayOf,
  prefixFor,
  timeOfDay,
  episodesOnDisk,
  firstFree,
  assignEpisode,
  seasonOf,
  seasonFolder,
  episodeStem,
} = require('../episodeNumbers');
const { isPlexShowMode, renameWithStem } = require('../layout');

const at = (iso) => Date.parse(iso) / 1000;

describe('episode numbers', () => {
  let seasonDir;

  beforeEach(() => {
    seasonDir = fs.mkdtempSync(path.join(os.tmpdir(), 'season-'));
  });

  afterEach(() => {
    fs.rmSync(seasonDir, { recursive: true, force: true });
  });

  test('the time of day reads as HHMM in UTC', () => {
    expect(timeOfDay(new Date('2026-10-05T00:00:00Z'))).toBe(0);
    expect(timeOfDay(new Date('2026-10-05T12:30:59Z'))).toBe(1230);
    expect(timeOfDay(new Date('2026-10-05T23:59:59Z'))).toBe(2359);
  });

  test('the day is the UTC day of the timestamp, else the upload date', () => {
    expect(prefixFor(dayOf({ timestamp: at('2026-10-05T23:30:00Z'), upload_date: '20261006' }))).toBe('S2026E1005');
    expect(prefixFor(dayOf({ upload_date: '20260102' }))).toBe('S2026E0102');
  });

  test('a timed upload takes its upload time, or the next free number', () => {
    const timestamp = at('2026-11-27T12:30:00Z');
    expect(assignEpisode({ id: 'a', timestamp, seasonDir })).toBe('S2026E11271230');
    expect(assignEpisode({ id: 'b', timestamp, seasonDir, takenFromDb: ['S2026E11271230', 'S2026E11271231'] }))
      .toBe('S2026E11271232');
  });

  test('a full 9999 falls back to the nearest free number below', () => {
    const taken = new Set(['S2026E10059998', 'S2026E10059999']);
    expect(firstFree('S2026E1005', 9998, taken)).toBe('S2026E10059997');
  });

  test('an untimed upload goes after the day\'s timed episodes', () => {
    expect(assignEpisode({
      id: 'c', upload_date: '20261005', seasonDir, takenFromDb: ['S2026E10051403', 'S2026E10042000', 'S2026E10050101'],
    })).toBe('S2026E10052400');
    expect(assignEpisode({
      id: 'd', upload_date: '20261005', seasonDir, takenFromDb: ['S2026E10052400'],
    })).toBe('S2026E10052401');
  });

  test('older six-digit numbers of the same day are left alone', () => {
    expect(assignEpisode({
      id: 'e', timestamp: at('2026-10-05T00:57:00Z'), seasonDir, takenFromDb: ['S2026E100557'],
    })).toBe('S2026E10050057');
  });

  test('a file on disk gives its number back and the others count as taken', () => {
    fs.writeFileSync(path.join(seasonDir, 'Chan - S2026E10051403 - Title [old1].mp4'), '');
    fs.writeFileSync(path.join(seasonDir, 'Chan - S2026E100503 - Ref [xx] here [me1].mp4'), '');
    expect(episodesOnDisk(seasonDir)).toEqual({ old1: 'S2026E10051403', me1: 'S2026E100503' });

    expect(assignEpisode({ id: 'me1', timestamp: at('2026-10-05T14:03:00Z'), seasonDir })).toBe('S2026E100503');
    expect(assignEpisode({ id: 'new', timestamp: at('2026-10-05T14:03:00Z'), seasonDir })).toBe('S2026E10051404');
    expect(episodesOnDisk(path.join(seasonDir, 'missing'))).toEqual({});
  });

  test('season helpers', () => {
    expect(seasonOf('S2026E100502')).toBe('2026');
    expect(seasonFolder('S2026E100502')).toBe('Season 2026');
    expect(EPISODE_IN_NAME.exec('Chan - S2026E100502 - T [id].mp4')[1]).toBe('S2026E100502');
    expect(EPISODE_IN_NAME.exec('Chan - S2026E11271230 - T [id].mp4')[1]).toBe('S2026E11271230');
  });
});

describe('episodeStem', () => {
  test('names an episode like main did', () => {
    expect(episodeStem('Chan', 'S2026E100557', 'T', 'abc')).toBe('Chan - S2026E100557 - T [abc]');
    expect(episodeStem('Chan', 'S2026E100557', 'a/b?', 'abc')).toBe('Chan - S2026E100557 - a#b# [abc]');
  });

  test('a 300-byte title is cut to 150 bytes, never inside a character', () => {
    const stem = episodeStem('Chan', 'S2026E100557', 'é'.repeat(150), 'abc');
    const title = stem.slice('Chan - S2026E100557 - '.length, -' [abc]'.length);
    expect(title).toBe('é'.repeat(75));
    expect(Buffer.byteLength(stem) + 32).toBeLessThanOrEqual(255);
  });

  test('a 200-byte show name is cut in the stem so the title keeps its minimum', () => {
    const stem = episodeStem('S'.repeat(200), 'S2026E100557', 'T'.repeat(300), 'abc');
    const [show, , rest] = stem.split(' - ');
    expect(show.length).toBeLessThan(200);
    expect(rest).toBe(`${'T'.repeat(MIN_TITLE_BYTES)} [abc]`);
    expect(Buffer.byteLength(stem) + 32 + 16).toBeLessThanOrEqual(255);
  });
});

describe('layout', () => {
  test('only fileNamingMode plexShow selects the mode', () => {
    expect(isPlexShowMode({ fileNamingMode: 'plexShow' })).toBe(true);
    expect(isPlexShowMode({ fileNamingMode: 'youtarr' })).toBe(false);
    expect(isPlexShowMode({})).toBe(false);
    expect(isPlexShowMode(null)).toBe(false);
  });

  test.each([
    ['Chan - T [id].mp4', 'Chan - S2026E100557 - T [id].mp4'],
    ['Chan - T [id].jpg', 'Chan - S2026E100557 - T [id].jpg'],
    ['Chan - T [id].en.srt', 'Chan - S2026E100557 - T [id].en.srt'],
    ['Chan - T [id].nfo', 'Chan - S2026E100557 - T [id].nfo'],
    ['Chan - T [id].info.json', 'Chan - S2026E100557 - T [id].info.json'],
    ['._Chan - T [id].mp4', '._Chan - S2026E100557 - T [id].mp4'],
    ['Other [zz].mp4', 'Other [zz].mp4'],
  ])('renameWithStem %s', (from, to) => {
    expect(renameWithStem(from, 'Chan - T [id]', 'Chan - S2026E100557 - T [id]')).toBe(to);
  });
});
