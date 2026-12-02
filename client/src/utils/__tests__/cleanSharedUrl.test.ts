import { cleanSharedUrl } from '../cleanSharedUrl';

describe('cleanSharedUrl', () => {
  test('YouTube keeps v and list and drops si and the fragment', () => {
    expect(cleanSharedUrl('https://www.youtube.com/watch?v=abc&list=PL1&si=xyz#t=5')).toBe(
      'https://www.youtube.com/watch?v=abc&list=PL1'
    );
  });

  test('Rumble drops its e9s tag', () => {
    expect(cleanSharedUrl('https://rumble.com/v123-title.html?e9s=src_v1_ucp')).toBe(
      'https://rumble.com/v123-title.html'
    );
  });

  test('Kick keeps the clip parameter', () => {
    expect(cleanSharedUrl('https://kick.com/streamer?clip=clip_1&utm_source=x')).toBe(
      'https://kick.com/streamer?clip=clip_1'
    );
  });

  test('an unknown site drops utm_* and keeps the rest', () => {
    expect(cleanSharedUrl('https://example.com/p?id=7&utm_medium=a&utm_campaign=b')).toBe(
      'https://example.com/p?id=7'
    );
  });

  test('a non-URL is returned unchanged', () => {
    expect(cleanSharedUrl('just words')).toBe('just words');
    expect(cleanSharedUrl('@handle')).toBe('@handle');
  });
});
