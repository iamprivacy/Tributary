// Tributary: the wordmark file that reads on the page behind it. The dark-ink file
// vanishes on the Linear theme (dark in both color modes) and on any theme in dark mode.
import { useThemeEngine } from '../../contexts/ThemeEngineContext';
import inkOnLight from '../../tributary-wordmark.svg';
import inkOnDark from '../../tributary-wordmark-light.svg';

export function isDarkSurface(themeMode?: string, colorMode?: string): boolean {
  return themeMode === 'linear' || colorMode === 'dark';
}

export function useWordmarkSrc(): string {
  const { themeMode, colorMode } = useThemeEngine();
  return isDarkSurface(themeMode, colorMode) ? inkOnDark : inkOnLight;
}
