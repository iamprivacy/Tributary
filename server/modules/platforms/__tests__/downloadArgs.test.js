/* eslint-env jest */

// yt-dlp's arguments for a manual YouTube download must stay exactly
// Youtarr's. The fixed list is the one a real 360p manual download of a
// YouTube video ran with in the container (bar the URL operand).
jest.mock('../../configModule', () => ({
  getConfig: jest.fn(),
  directoryPath: '/usr/src/app/data',
  ffmpegPath: '/usr/bin/ffmpeg',
  getCookiesPath: jest.fn(() => null),
  getYtdlpCacheDir: jest.fn(() => '/app/config/.yt-dlp-cache'),
}));
jest.mock('../../archiveModule', () => ({
  getArchivePath: jest.fn(() => '/app/config/complete.list'),
}));
jest.mock('../../download/tempPathManager', () => ({
  isEnabled: jest.fn(() => true),
  getTempBasePath: jest.fn(() => '/usr/src/app/data/.youtarr_tmp'),
}));
jest.mock('../../../logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const fs = require('fs');
const path = require('path');
const configModule = require('../../configModule');
const YtdlpCommandBuilder = require('../../download/ytdlpCommandBuilder');
const { adaptDownloadArgs, splitByPlatform } = require('../downloads');

const CHANNEL = '%(uploader,channel,uploader_id).80B';
const VIDEO = `${CHANNEL} - %(title).64B`;
const TEMP = '/usr/src/app/data/.youtarr_tmp';

function youtubeBaseline() {
  return [
    '-4',
    '--sleep-requests', '1',
    '--paths', `temp:${TEMP}`,
    '--cache-dir', '/app/config/.yt-dlp-cache',
    '--windows-filenames',
    '--ffmpeg-location', '/usr/bin/ffmpeg',
    '--socket-timeout', '30',
    '--throttled-rate', '100K',
    '--retries', '2',
    '--fragment-retries', '2',
    '--concurrent-fragments', '4',
    '--extractor-retries', '3',
    '--retry-sleep', 'http:5',
    '--newline',
    '--progress',
    '--progress-template',
    '{"percent":"%(progress._percent_str)s","downloaded":"%(progress.downloaded_bytes|0)s","total":"%(progress.total_bytes,progress.total_bytes_estimate|0)s","speed":"%(progress.speed|0)s","eta":"%(progress.eta|0)s"}',
    '--output-na-placeholder', 'Unknown Channel',
    '--replace-in-metadata', 'uploader_id', '^@', '',
    '-f', 'bestvideo[height<=360][ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
    '-S', 'res,vcodec:avc',
    '--write-thumbnail',
    '--convert-thumbnails', 'jpg',
    '--download-archive', '/app/config/complete.list',
    '--ignore-errors',
    '--embed-metadata',
    '--write-info-json',
    '--no-write-playlist-metafiles',
    '--extractor-args', 'youtubetab:tab=videos;sort=dd',
    '--match-filter', 'availability!=subscriber_only & !is_live & live_status!=is_upcoming',
    '-o', `${TEMP}/${CHANNEL}/${VIDEO} - %(id)s/${VIDEO} [%(id)s].%(ext)s`,
    '--datebefore', 'now',
    '-o', `thumbnail:${TEMP}/${CHANNEL}/${VIDEO} - %(id)s/${VIDEO} [%(id)s]`,
    '-o', 'pl_thumbnail:',
    '--exec', `node ${path.resolve(__dirname, '../../videoDownloadPostProcessFiles.js')} {}`,
  ];
}

function manualArgs(resolution = '360', allowRedownload = false) {
  return YtdlpCommandBuilder.getBaseCommandArgsForManualDownload(
    resolution, allowRedownload, null, false,
    { cookiesEnabled: true, membersFilter: 'availability!=subscriber_only' }
  );
}

describe('download arguments per platform', () => {
  beforeEach(() => {
    configModule.getConfig.mockReturnValue({
      preferredResolution: '1080',
      downloadSocketTimeoutSeconds: 30,
      downloadThrottledRate: '100K',
      downloadRetryCount: 2,
      ytdlpIpFamily: 'ipv4',
      ytdlpDownloadRateLimit: '',
      ytdlpCustomArgs: '',
      subtitlesEnabled: false,
      sponsorblockEnabled: false,
    });
  });

  // Both file naming modes: the Plex TV show layout is made after the download.
  test.each(['youtarr', 'plexShow'])('YouTube\'s manual download arguments match the fixed list (%s naming)', (mode) => {
    configModule.getConfig.mockReturnValue({ ...configModule.getConfig(), fileNamingMode: mode });
    expect(manualArgs()).toEqual(youtubeBaseline());
  });

  test('allowRedownload drops the archive for every platform; YouTube differs by those two arguments only', () => {
    const baseline = youtubeBaseline();
    const at = baseline.indexOf('--download-archive');
    expect(manualArgs('360', true)).toEqual([...baseline.slice(0, at), ...baseline.slice(at + 2)]);
    for (const platform of ['rumble', 'twitch', 'kick', 'odysee', 'bitchute']) {
      const args = adaptDownloadArgs(manualArgs('360', true), platform);
      expect(args).not.toContain('--download-archive');
      expect(args.includes('--impersonate')).toBe(platform === 'rumble');
    }
  });

  test('Rumble: height-capped single files, tolerant filter, impersonation', () => {
    const args = adaptDownloadArgs(manualArgs(), 'rumble');
    const format = args[args.indexOf('-f') + 1];
    expect(format).toBe(
      'bestvideo[height<=360][ext=mp4]+bestaudio[ext=m4a]/best[height<=360][ext=mp4]/best[height<=360]/best[ext=mp4]/best'
    );
    expect(args[args.indexOf('--match-filter') + 1]).toBe(
      'availability!=?subscriber_only & !is_live & live_status!=?is_upcoming'
    );
    expect(args.slice(-2)).toEqual(['--impersonate', 'chrome']);
  });

  test('Twitch and Kick get the format and filter but no impersonation', () => {
    for (const platform of ['twitch', 'kick', 'odysee', 'bitchute']) {
      const args = adaptDownloadArgs(manualArgs('720'), platform);
      expect(args).not.toContain('--impersonate');
      expect(args[args.indexOf('-f') + 1]).toContain('best[height<=720][ext=mp4]/best[height<=720]/best[ext=mp4]');
      // Kick adds its plugin folder (next test)
      expect(args.length).toBe(youtubeBaseline().length + (platform === 'kick' ? 2 : 0));
    }
  });

  test('Kick runs load the helper\'s yt-dlp plugin for past broadcasts, keeping the archive; no other platform does', () => {
    const args = adaptDownloadArgs(manualArgs(), 'kick');
    const dir = args[args.indexOf('--plugin-dirs') + 1];
    expect(dir).toBe(path.resolve(__dirname, '../../../../helper/ytdlp_plugins'));
    const plugin = fs.readFileSync(path.join(dir, 'tributary/yt_dlp_plugins/extractor/tributary_kick.py'), 'utf8');
    // It replaces kick:vod only (same extractor key, so the archive line stays `kickvod <uuid>`); clips keep KickClipIE.
    expect(plugin).toMatch(/class \w+\(KickVODIE, plugin_name='tributary'\)/);
    expect(plugin).not.toMatch(/KickClipIE/);
    expect(args[args.indexOf('--download-archive') + 1]).toBe('/app/config/complete.list');
    expect(args.slice(0, -2)).toEqual(adaptDownloadArgs(manualArgs(), 'twitch'));
    for (const platform of ['rumble', 'twitch', 'odysee', 'bitchute']) {
      expect(adaptDownloadArgs(manualArgs(), platform)).not.toContain('--plugin-dirs');
    }
    expect(manualArgs()).not.toContain('--plugin-dirs');
  });

  test('duration filters of a channel run tolerate a missing duration', () => {
    const args = ['--match-filter', 'availability!=subscriber_only & !is_live & live_status!=is_upcoming & duration >= 60 & duration <= 659 & title ~= \'a!=b\''];
    adaptDownloadArgs(args, 'twitch');
    expect(args[1]).toBe('availability!=?subscriber_only & !is_live & live_status!=?is_upcoming & duration >=? 60 & duration <=? 659 & title ~= \'a!=b\'');
  });

  test('audio-only format is left alone', () => {
    const args = ['-f', 'bestaudio[ext=m4a]/bestaudio/best'];
    adaptDownloadArgs(args, 'kick');
    expect(args.slice(0, 2)).toEqual(['-f', 'bestaudio[ext=m4a]/bestaudio/best']);
  });

  test('splitByPlatform keeps order and puts YouTube under null', () => {
    expect(splitByPlatform([
      'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      'https://rumble.com/v7chsm8-x.html',
      'https://kick.com/a/clips/clip_01',
      'https://rumble.com/v7chsm9-y.html',
    ])).toEqual([
      { platform: null, urls: ['https://www.youtube.com/watch?v=jNQXAC9IVRw'] },
      { platform: 'rumble', urls: ['https://rumble.com/v7chsm8-x.html', 'https://rumble.com/v7chsm9-y.html'] },
      { platform: 'kick', urls: ['https://kick.com/a/clips/clip_01'] },
    ]);
  });
});
