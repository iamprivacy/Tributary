import React from 'react';
import {
  OTHER_SITE,
  platformFor,
  platformLabel,
  platformsIn,
  platformOfUrl,
  siteLabelForUrl,
  supportedSitesText,
} from '../platforms';

describe('platforms', () => {
  test('platformFor knows the platforms and labels others by name', () => {
    expect(platformFor('rumble')).toMatchObject({ key: 'rumble', label: 'Rumble' });
    expect(platformFor('Twitch').key).toBe('twitch');
    expect(platformFor('dailymotion')).toMatchObject({ key: 'dailymotion', label: 'Dailymotion' });
    expect(platformFor(null)).toMatchObject({ key: 'other', label: 'Other' });
  });

  test('BitChute has its own logo in the color it is given', () => {
    const { Icon, color } = platformFor('bitchute');
    const svg = Icon({ size: 18, color }) as React.ReactElement<{ fill: string; width: number; viewBox: string }>;
    expect(svg.type).toBe('svg');
    expect(svg.props).toMatchObject({ fill: '#EF4137', width: 18, viewBox: '0 0 128 128' });
  });

  test('platformsIn lists each platform once in filter order, others last', () => {
    expect(platformsIn(['kick', 'youtube', 'kick', 'zed', 'rumble']).map((p) => p.key)).toEqual([
      'youtube',
      'rumble',
      'kick',
      'zed',
    ]);
  });

  describe('platformOfUrl', () => {
    test.each([
      ['https://rumble.com/c/x', 'rumble'],
      ['https://www.twitch.tv/someone', 'twitch'],
      ['kick.com/someone', 'kick'],
      ['https://odysee.com/@x:1', 'odysee'],
      ['https://www.bitchute.com/channel/x/', 'bitchute'],
    ])('%s is %s', (url, platform) => {
      expect(platformOfUrl(url)).toBe(platform);
    });

    test('YouTube and bad input are null', () => {
      expect(platformOfUrl('https://www.youtube.com/@x')).toBeNull();
      expect(platformOfUrl('https://www.youtube-nocookie.com/embed/jNQXAC9IVRw')).toBeNull();
      expect(platformOfUrl('foo.bar')).toBeNull();
      expect(platformOfUrl('vimeo.com/12345')).toBeNull();
      expect(platformOfUrl('')).toBeNull();
      expect(platformOfUrl(undefined)).toBeNull();
      expect(platformOfUrl('http://')).toBeNull();
    });

    test('other sites and look-alike hosts are another site, never the platform they imitate', () => {
      expect(platformOfUrl('https://vimeo.com/user1')).toBe(OTHER_SITE);
      expect(platformOfUrl('https://notrumble.com/c/x')).toBe(OTHER_SITE);
      expect(platformOfUrl('https://youtube.com.example.org/watch?v=x')).toBe(OTHER_SITE);
    });
  });

  test('platformLabel names YouTube when no platform is stored', () => {
    expect(platformLabel(null)).toBe('YouTube');
    expect(platformLabel('kick')).toBe('Kick');
  });

  test('siteLabelForUrl names the platform, or the host of any other site', () => {
    expect(siteLabelForUrl('https://www.youtube.com/@x')).toBe('YouTube');
    expect(siteLabelForUrl('rumble.com/c/x')).toBe('Rumble');
    expect(siteLabelForUrl('https://www.vimeo.com/123')).toBe('vimeo.com');
  });

  test('supportedSitesText lists every platform', () => {
    expect(supportedSitesText()).toBe('YouTube, Rumble, Twitch, Kick, Odysee and BitChute');
  });
});
