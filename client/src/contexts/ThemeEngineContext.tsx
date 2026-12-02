// Tributary: the Material theme is the default and is ripple-enabled; a stored theme choice wins;
// the color mode is saved only when chosen, so the server default applies until then.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ALL_THEMES, ThemeMode, getThemeById } from '../themes';
import { installMaterialRipple } from '../themes/materialRipple';

const DEFAULT_THEME_MODE: ThemeMode = 'material';
const DEFAULT_COLOR_MODE: 'light' | 'dark' = 'dark';

interface ThemeEngineState {
  themeMode: ThemeMode;
  colorMode: 'light' | 'dark';
  motionEnabled: boolean;
  showHeaderLogo: boolean;
  showHeaderWordmark: boolean;
  showSectionIcons: boolean;
  setThemeMode: (mode: ThemeMode) => void;
  // A choice is saved in this browser; { remember: false } only applies the
  // mode, for the server default while nothing was chosen here
  setColorMode: (mode: 'light' | 'dark', options?: { remember?: boolean }) => void;
  setMotionEnabled: (enabled: boolean) => void;
  setShowHeaderLogo: (enabled: boolean) => void;
  setShowHeaderWordmark: (enabled: boolean) => void;
  setShowSectionIcons: (enabled: boolean) => void;
}

const THEME_STORAGE_KEY = 'uiThemeMode';
const COLOR_MODE_STORAGE_KEY = 'uiColorMode';
const MOTION_STORAGE_KEY = 'uiMotionEnabled';
const HEADER_LOGO_STORAGE_KEY = 'uiHeaderLogoVisible';
const HEADER_WORDMARK_STORAGE_KEY = 'uiHeaderWordmarkVisible';
const SECTION_ICONS_STORAGE_KEY = 'uiSectionIconsVisible';

const ThemeEngineContext = createContext<ThemeEngineState | undefined>(undefined);

const FALLBACK_THEME_ENGINE: ThemeEngineState = {
  themeMode: DEFAULT_THEME_MODE,
  colorMode: DEFAULT_COLOR_MODE,
  motionEnabled: false,
  showHeaderLogo: true,
  showHeaderWordmark: true,
  showSectionIcons: true,
  setThemeMode: () => {},
  setColorMode: () => {},
  setMotionEnabled: () => {},
  setShowHeaderLogo: () => {},
  setShowHeaderWordmark: () => {},
  setShowSectionIcons: () => {},
};

const isThemeMode = (value: string | null): value is ThemeMode => {
  return value !== null && value in ALL_THEMES;
};

const readInitialThemeMode = (): ThemeMode => {
  if (typeof window === 'undefined') return DEFAULT_THEME_MODE;
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  return isThemeMode(stored) ? stored : DEFAULT_THEME_MODE;
};

const readInitialColorMode = (): 'light' | 'dark' => {
  if (typeof window === 'undefined') return DEFAULT_COLOR_MODE;
  const stored = localStorage.getItem(COLOR_MODE_STORAGE_KEY);
  if (stored === 'dark' || stored === 'light') return stored;
  // With no choice saved here the server's default (darkModeEnabled) applies
  // once the config loads (App.tsx)
  return DEFAULT_COLOR_MODE;
};

const getScopedPreferenceStorageKey = (baseKey: string, mode: ThemeMode) => `${baseKey}:${mode}`;

const readThemeScopedPreference = (
  mode: ThemeMode,
  baseKey: string,
  fallbackValue: boolean
) => {
  if (typeof window === 'undefined') {
    return fallbackValue;
  }

  const scopedValue = localStorage.getItem(getScopedPreferenceStorageKey(baseKey, mode));
  if (scopedValue !== null) {
    return scopedValue === 'true';
  }

  const legacyValue = localStorage.getItem(baseKey);
  if (legacyValue !== null) {
    return legacyValue === 'true';
  }

  return fallbackValue;
};

export function ThemeEngineProvider({ children }: { children: React.ReactNode }) {
  const [themeMode, setThemeMode] = useState<ThemeMode>(readInitialThemeMode);
  const appliedTokenKeysRef = useRef<string[]>([]);

  const [motionEnabled, setMotionEnabled] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const stored = localStorage.getItem(MOTION_STORAGE_KEY);
    if (stored === null) {
      return false;
    }
    return stored === 'true';
  });

  const [colorMode, setColorModeState] = useState<'light' | 'dark'>(readInitialColorMode);
  // Saved only when chosen, so a browser with no choice of its own still
  // follows the server's default
  const setColorMode = useCallback((mode: 'light' | 'dark', options?: { remember?: boolean }) => {
    setColorModeState(mode);
    if (options?.remember !== false && typeof window !== 'undefined') {
      localStorage.setItem(COLOR_MODE_STORAGE_KEY, mode);
    }
  }, []);

  const [showHeaderLogo, setShowHeaderLogo] = useState<boolean>(() => {
    const initialTheme = getThemeById(themeMode);
    return readThemeScopedPreference(
      themeMode,
      HEADER_LOGO_STORAGE_KEY,
      initialTheme.headerPreferences.showLogoDefault
    );
  });

  const [showHeaderWordmark, setShowHeaderWordmark] = useState<boolean>(() => {
    const initialTheme = getThemeById(themeMode);
    return readThemeScopedPreference(
      themeMode,
      HEADER_WORDMARK_STORAGE_KEY,
      initialTheme.headerPreferences.showWordmarkDefault
    );
  });

  const [showSectionIcons, setShowSectionIcons] = useState<boolean>(() => {
    return readThemeScopedPreference(themeMode, SECTION_ICONS_STORAGE_KEY, true);
  });

  useEffect(() => {
    const theme = getThemeById(themeMode);
    setShowHeaderLogo(
      readThemeScopedPreference(
        themeMode,
        HEADER_LOGO_STORAGE_KEY,
        theme.headerPreferences.showLogoDefault
      )
    );
    setShowHeaderWordmark(
      readThemeScopedPreference(
        themeMode,
        HEADER_WORDMARK_STORAGE_KEY,
        theme.headerPreferences.showWordmarkDefault
      )
    );
    setShowSectionIcons(readThemeScopedPreference(themeMode, SECTION_ICONS_STORAGE_KEY, true));
  }, [themeMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    
    const theme = getThemeById(themeMode);
    document.body.dataset.theme = themeMode;
    document.body.dataset.layout = theme.layoutMode;
    document.body.dataset.colorMode = colorMode;
    document.documentElement.setAttribute('data-theme', colorMode);
    document.body.classList.toggle('dark', colorMode === 'dark');
    
    // Inject CSS variables for the theme
    const root = document.documentElement;
    const tokens = theme.tokens[colorMode];
    
    const isHslTriplet = (val: string) =>
      /^-?[\d.]+\s+-?[\d.]+%\s+-?[\d.]+%$/.test(val.trim());

    const color = (val: string) => {
      if (
        val.includes('hsl') ||
        val.includes('#') ||
        val.includes('rgb') ||
        val.includes('var(') ||
        val.includes('gradient') ||
        val.includes('px') ||
        val.includes('rem') ||
        val.includes('ms') ||
        val.includes('deg') ||
        val.includes('cubic-bezier') ||
        val.includes('shadow') ||
        val.includes('(')
      ) {
        return val;
      }

      return isHslTriplet(val) ? `hsl(${val})` : val;
    };

    // Drop tokens the previous theme set that this one does not define, so
    // they fall back to the stylesheet defaults instead of leaking across themes
    appliedTokenKeysRef.current.forEach((key) => {
      if (!(key in tokens)) {
        root.style.removeProperty(`--${key}`);
        root.style.removeProperty(`--${key}-raw`);
      }
    });

    Object.entries(tokens).forEach(([key, value]) => {
      const val = value as string;
      root.style.setProperty(`--${key}`, color(val));
      if (isHslTriplet(val)) {
        root.style.setProperty(`--${key}-raw`, val);
      } else {
        root.style.removeProperty(`--${key}-raw`);
      }
    });
    appliedTokenKeysRef.current = Object.keys(tokens);

    localStorage.setItem(THEME_STORAGE_KEY, themeMode);
  }, [themeMode, colorMode]);

  useEffect(() => {
    if (typeof window === 'undefined' || themeMode !== 'material') return;
    return installMaterialRipple();
  }, [themeMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    document.body.dataset.motion = motionEnabled ? 'on' : 'off';
    localStorage.setItem(MOTION_STORAGE_KEY, String(motionEnabled));
  }, [motionEnabled]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem(getScopedPreferenceStorageKey(HEADER_LOGO_STORAGE_KEY, themeMode), String(showHeaderLogo));
  }, [showHeaderLogo, themeMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem(
      getScopedPreferenceStorageKey(HEADER_WORDMARK_STORAGE_KEY, themeMode),
      String(showHeaderWordmark)
    );
  }, [showHeaderWordmark, themeMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    localStorage.setItem(
      getScopedPreferenceStorageKey(SECTION_ICONS_STORAGE_KEY, themeMode),
      String(showSectionIcons)
    );
  }, [showSectionIcons, themeMode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const selector = '[data-chip], .sticker, .wiggle-card';
    const tiltOptions = [-2, 2];

    const applyTilt = (element: HTMLElement) => {
      if (themeMode !== 'playful' || !motionEnabled) {
        element.style.setProperty('--sticker-tilt', '0deg');
        return;
      }

      if (!element.dataset.stickerTilt) {
        const tilt = tiltOptions[Math.floor(Math.random() * tiltOptions.length)];
        element.dataset.stickerTilt = String(tilt);
      }

      element.style.setProperty('--sticker-tilt', `${element.dataset.stickerTilt}deg`);
    };

    const applyAllTilts = () => {
      document.querySelectorAll(selector).forEach((node) => {
        applyTilt(node as HTMLElement);
      });
    };

    applyAllTilts();

    if (themeMode !== 'playful' || !motionEnabled) {
      return;
    }

    const pendingElements = new Set<HTMLElement>();
    let frameId: number | null = null;

    const queueElement = (element: Element) => {
      if (!(element instanceof HTMLElement)) {
        return;
      }

      if (element.matches(selector)) {
        pendingElements.add(element);
      }

      element.querySelectorAll(selector).forEach((node) => {
        pendingElements.add(node as HTMLElement);
      });
    };

    const flushPending = () => {
      frameId = null;
      pendingElements.forEach((element) => applyTilt(element));
      pendingElements.clear();
    };

    const scheduleFlush = () => {
      if (frameId !== null) {
        return;
      }

      frameId = window.requestAnimationFrame(flushPending);
    };

    const observer = new MutationObserver((records) => {
      records.forEach((record) => {
        if (record.type === 'attributes') {
          queueElement(record.target as Element);
          return;
        }

        record.addedNodes.forEach((node) => {
          if (node instanceof Element) {
            queueElement(node);
          }
        });
      });

      scheduleFlush();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'data-chip'],
    });

    return () => {
      observer.disconnect();
      if (frameId !== null) {
        window.cancelAnimationFrame(frameId);
      }
      pendingElements.clear();
    };
  }, [themeMode, motionEnabled]);

  const value = useMemo(
    () => ({
      themeMode,
      colorMode,
      motionEnabled,
      showHeaderLogo,
      showHeaderWordmark,
      showSectionIcons,
      setThemeMode,
      setColorMode,
      setMotionEnabled,
      setShowHeaderLogo,
      setShowHeaderWordmark,
      setShowSectionIcons,
    }),
    [themeMode, colorMode, setColorMode, motionEnabled, showHeaderLogo, showHeaderWordmark, showSectionIcons]
  );

  return <ThemeEngineContext.Provider value={value}>{children}</ThemeEngineContext.Provider>;
}

export function useThemeEngine() {
  const context = useContext(ThemeEngineContext);
  return context ?? FALLBACK_THEME_ENGINE;
}
