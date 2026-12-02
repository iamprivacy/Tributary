import { parseVideoUrls } from '../urlParser';

describe('parseVideoUrls', () => {
  const emptySet = new Set<string>();

  describe('valid URL formats', () => {
    test('parses standard youtube.com/watch URLs', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0]).toEqual({
        url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        youtubeId: 'dQw4w9WgXcQ',
      });
    });

    test('parses youtu.be short URLs', () => {
      const result = parseVideoUrls(
        'https://youtu.be/dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
      expect(result.valid[0].url).toBe(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
    });

    test('parses youtube.com/shorts URLs', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/shorts/dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('parses youtube.com/embed URLs', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/embed/dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('parses youtube.com/live URLs', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/live/dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('parses m.youtube.com URLs', () => {
      const result = parseVideoUrls(
        'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('parses music.youtube.com URLs', () => {
      const result = parseVideoUrls(
        'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('parses URLs without www prefix', () => {
      const result = parseVideoUrls(
        'https://youtube.com/watch?v=dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('parses URLs without https prefix', () => {
      const result = parseVideoUrls(
        'youtube.com/watch?v=dQw4w9WgXcQ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('strips extra query params and canonicalizes URL', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf&t=42s',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].url).toBe(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
    });

    test('handles youtu.be URLs with tracking params', () => {
      const result = parseVideoUrls(
        'https://youtu.be/dQw4w9WgXcQ?si=abc123def456',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].url).toBe(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      );
    });
  });

  describe('multiple URLs', () => {
    test('parses multiple URLs separated by newlines', () => {
      const input = [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://youtu.be/jNQXAC9IVRw',
        'https://www.youtube.com/shorts/9bZkp7q19f0',
      ].join('\n');

      const result = parseVideoUrls(input, emptySet);
      expect(result.valid).toHaveLength(3);
      expect(result.valid.map((v) => v.youtubeId)).toEqual([
        'dQw4w9WgXcQ',
        'jNQXAC9IVRw',
        '9bZkp7q19f0',
      ]);
    });

    test('handles Windows-style line endings', () => {
      const input =
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ\r\nhttps://youtu.be/jNQXAC9IVRw';

      const result = parseVideoUrls(input, emptySet);
      expect(result.valid).toHaveLength(2);
    });

    test('skips blank lines', () => {
      const input =
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ\n\n\nhttps://youtu.be/jNQXAC9IVRw\n\n';

      const result = parseVideoUrls(input, emptySet);
      expect(result.valid).toHaveLength(2);
      expect(result.invalid).toHaveLength(0);
    });
  });

  describe('deduplication', () => {
    test('deduplicates within batch', () => {
      const input = [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://youtu.be/dQw4w9WgXcQ',
      ].join('\n');

      const result = parseVideoUrls(input, emptySet);
      expect(result.valid).toHaveLength(1);
      expect(result.duplicates).toHaveLength(1);
    });

    test('deduplicates against existing queue', () => {
      const existingIds = new Set(['dQw4w9WgXcQ']);
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        existingIds
      );
      expect(result.valid).toHaveLength(0);
      expect(result.duplicates).toHaveLength(1);
    });

    test('deduplicates same video in different URL formats', () => {
      const input = [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://youtu.be/dQw4w9WgXcQ',
        'https://www.youtube.com/shorts/dQw4w9WgXcQ',
      ].join('\n');

      const result = parseVideoUrls(input, emptySet);
      expect(result.valid).toHaveLength(1);
      expect(result.duplicates).toHaveLength(2);
    });
  });

  describe('invalid lines', () => {
    // Tributary: any other site yt-dlp reads is taken as a single video
    test('takes a link to another site as a video', () => {
      const result = parseVideoUrls('https://vimeo.com/12345', emptySet);
      expect(result.valid).toHaveLength(1);
      expect(result.invalid).toHaveLength(0);
    });

    test('marks random text as invalid', () => {
      const result = parseVideoUrls('just some random text', emptySet);
      expect(result.valid).toHaveLength(0);
      expect(result.invalid).toHaveLength(1);
    });

    test('marks YouTube channel URLs as invalid', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/@SomeChannel',
        emptySet
      );
      expect(result.valid).toHaveLength(0);
      expect(result.invalid).toHaveLength(1);
    });
  });

  describe('playlist detection', () => {
    test('detects playlist URLs without video ID', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf',
        emptySet
      );
      expect(result.valid).toHaveLength(0);
      expect(result.playlistLines).toHaveLength(1);
    });

    test('still extracts video from URL with both video ID and list param', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLrAXtmErZgOeiKm4sgNOknGvNjby9efdf',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
      expect(result.playlistLines).toHaveLength(0);
    });
  });

  describe('mixed input', () => {
    test('correctly categorizes mixed valid/invalid/duplicate/playlist lines', () => {
      const existingIds = new Set(['xXexist1ng_']);
      const input = [
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
        'https://www.youtube.com/watch?v=xXexist1ng_',
        'https://www.youtube.com/playlist?list=PLrAXtmErZgOeiKm4',
        'not a url at all',
        'https://www.youtube.com/watch?v=jNQXAC9IVRw',
        'https://youtu.be/dQw4w9WgXcQ',
      ].join('\n');

      const result = parseVideoUrls(input, existingIds);
      expect(result.valid).toHaveLength(2);
      expect(result.duplicates).toHaveLength(2); // xXexist1ng_ + dQw4w9WgXcQ duplicate
      expect(result.invalid).toHaveLength(1);
      expect(result.playlistLines).toHaveLength(1);
    });
  });

  describe('edge cases', () => {
    test('returns empty results for empty string', () => {
      const result = parseVideoUrls('', emptySet);
      expect(result.valid).toHaveLength(0);
      expect(result.duplicates).toHaveLength(0);
      expect(result.invalid).toHaveLength(0);
      expect(result.playlistLines).toHaveLength(0);
    });

    test('returns empty results for whitespace-only string', () => {
      const result = parseVideoUrls('   \n\n   ', emptySet);
      expect(result.valid).toHaveLength(0);
    });

    test('handles URLs with leading/trailing whitespace', () => {
      const result = parseVideoUrls(
        '   https://www.youtube.com/watch?v=dQw4w9WgXcQ   ',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('dQw4w9WgXcQ');
    });

    test('handles video IDs with hyphens and underscores', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=a-b_c1D2E3F',
        emptySet
      );
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].youtubeId).toBe('a-b_c1D2E3F');
    });

    test('rejects video IDs that are too short', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=tooshort',
        emptySet
      );
      expect(result.valid).toHaveLength(0);
      expect(result.invalid).toHaveLength(1);
    });

    test('rejects video IDs that are too long', () => {
      const result = parseVideoUrls(
        'https://www.youtube.com/watch?v=toolongvideoid',
        emptySet
      );
      expect(result.valid).toHaveLength(0);
      expect(result.invalid).toHaveLength(1);
    });
  });

  // Tributary: links from other platforms
  describe('other platforms', () => {
    const rumble = 'https://rumble.com/v5abcd-some-video.html';

    test('keeps a Rumble link without its tracking tag, keyed by the cleaned link', () => {
      const result = parseVideoUrls(`${rumble}?e9s=src_v1_ucp`, emptySet);
      expect(result.valid).toEqual([{ url: rumble, youtubeId: rumble }]);
    });

    test('sees the same Rumble link twice as a duplicate', () => {
      const result = parseVideoUrls(`${rumble}\n${rumble}?e9s=abc`, emptySet);
      expect(result.valid).toHaveLength(1);
      expect(result.duplicates).toHaveLength(1);
    });

    test('keeps ?clip= on a Kick clip link', () => {
      const result = parseVideoUrls('https://kick.com/somechannel?clip=clip_01ABC&utm_source=x', emptySet);
      expect(result.valid).toHaveLength(1);
      expect(result.valid[0].url).toContain('clip=clip_01ABC');
      expect(result.valid[0].url).not.toContain('utm_source');
    });

    test('rejects a bare word and takes another site', () => {
      const result = parseVideoUrls('hello\nhttps://vimeo.com/12345', emptySet);
      expect(result.valid.map((v) => v.url)).toEqual(['https://vimeo.com/12345']);
      expect(result.invalid).toHaveLength(1);
    });

    test('still sends a YouTube playlist line to playlistLines', () => {
      const result = parseVideoUrls('https://www.youtube.com/playlist?list=PLabc123', emptySet);
      expect(result.playlistLines).toHaveLength(1);
      expect(result.valid).toHaveLength(0);
    });

    test('does not treat a Rumble link with playlist in its path as a playlist line', () => {
      const result = parseVideoUrls('https://rumble.com/user/playlist/v5abcd.html', emptySet);
      expect(result.playlistLines).toHaveLength(0);
      expect(result.valid).toHaveLength(1);
    });
  });
});
