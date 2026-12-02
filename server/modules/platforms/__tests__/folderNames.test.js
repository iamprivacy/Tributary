/* eslint-env jest */
const { pickFolderName, isYoutubeClashFolder } = require('../folderNames');

const row = (folder_name, platform, creator_id = null) => ({ folder_name, uploader: folder_name, platform, creator_id });

describe('pickFolderName', () => {
  test('the first channel of a name keeps the plain folder', () => {
    expect(pickFolderName('xQc', 'twitch', [])).toBe('xQc');
    expect(pickFolderName('xQc', 'kick', [row('Other', 'twitch')])).toBe('xQc');
  });

  test('the same name on another platform gets the platform', () => {
    expect(pickFolderName('xQc', 'kick', [row('xQc', 'twitch')])).toBe('xQc (Kick)');
    expect(pickFolderName('Some Show', 'bitchute', [row('Some Show', 'youtube')])).toBe('Some Show (BitChute)');
  });

  test('a case-only difference counts as the same folder', () => {
    expect(pickFolderName('XQC', 'rumble', [row('xqc', 'kick')])).toBe('XQC (Rumble)');
  });

  test('a row without folder_name is compared by its uploader', () => {
    expect(pickFolderName('xQc', 'kick', [{ folder_name: null, uploader: 'xQc', platform: 'youtube' }])).toBe('xQc (Kick)');
  });

  test('channels of the same creator share the folder', () => {
    expect(pickFolderName('xQc', 'kick', [row('xQc', 'twitch', 7)], 7)).toBe('xQc');
    expect(pickFolderName('xQc', 'kick', [row('xQc', 'twitch', 7)], 8)).toBe('xQc (Kick)');
  });

  test('YouTube: unchanged with no clash or a YouTube namesake, suffixed after another platform', () => {
    expect(pickFolderName('jawed', 'youtube', [])).toBe('jawed');
    expect(pickFolderName('jawed', 'youtube', [row('jawed', 'youtube'), row('jawed', null)])).toBe('jawed');
    expect(pickFolderName('jawed', 'youtube', [row('Jawed', 'kick')])).toBe('jawed (YouTube)');
  });
});

describe('isYoutubeClashFolder', () => {
  test('true only for the downloaded folder plus " (YouTube)"', () => {
    expect(isYoutubeClashFolder('xQc (YouTube)', 'xQc')).toBe(true);
    expect(isYoutubeClashFolder('xQc', 'xQc')).toBe(false);
    expect(isYoutubeClashFolder('Old Name (YouTube)', 'New Name')).toBe(false);
    expect(isYoutubeClashFolder(null, 'xQc')).toBe(false);
  });
});
