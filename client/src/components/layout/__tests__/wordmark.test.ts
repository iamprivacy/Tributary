import { isDarkSurface } from '../wordmark';

describe('isDarkSurface', () => {
  it('is dark on the Linear theme in either color mode', () => {
    expect(isDarkSurface('linear', 'light')).toBe(true);
    expect(isDarkSurface('linear', 'dark')).toBe(true);
  });

  it('is dark in dark mode on any theme', () => {
    expect(isDarkSurface('flat', 'dark')).toBe(true);
    expect(isDarkSurface('playful', 'dark')).toBe(true);
  });

  it('is light on the light Flat and Playful themes', () => {
    expect(isDarkSurface('flat', 'light')).toBe(false);
    expect(isDarkSurface('playful', 'light')).toBe(false);
  });
});
