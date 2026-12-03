import React, { useLayoutEffect, useRef, useState } from 'react';
import {
  Box,
  Typography,
  IconButton,
} from '../ui';
import { Link as RouterLink } from 'react-router-dom';
import {
  Menu as MenuIcon,
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
} from '../../lib/icons';
import { getThemeById, getThemeLayoutCssVars, ThemeLayoutPolicy } from '../../themes';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useThemeEngine } from '../../contexts/ThemeEngineContext';
import { NavHeaderActions } from './NavHeaderActions';
import { NavHeaderTopItems } from './NavHeaderTopItems';
import { HeaderTrim } from './HeaderTrim';
import { useHeaderTrim } from './HeaderTrim/useHeaderTrim';
import { HEADER_HEIGHT_DESKTOP, NAV_DRAWER_SECTION_BUTTON_GUTTER } from './navLayoutConstants';
import { NavItem } from './navigation';
import { useWordmarkSrc } from './wordmark'; // Tributary: wordmark that reads on dark themes
import './layoutFallback.css';

interface NavHeaderProps {
  appName: string;
  layoutPolicy: ThemeLayoutPolicy;
  navItems: NavItem[];
  token: string | null;
  isPlatformManaged: boolean;
  versionLabel?: string;
  updateAvailable: boolean;
  updateTooltip?: string;
  ytDlpUpdateAvailable?: boolean;
  ytDlpUpdateTooltip?: string;
  onLogout?: () => void;
  toggleDrawer: () => void;
  APP_BAR_TOGGLE_SIZE: number;
  isCollapsed: boolean;
}

export const NavHeader: React.FC<NavHeaderProps> = ({
  appName,
  layoutPolicy,
  navItems,
  token,
  isPlatformManaged,
  versionLabel,
  updateAvailable,
  updateTooltip,
  ytDlpUpdateAvailable = false,
  ytDlpUpdateTooltip,
  onLogout,
  toggleDrawer,
  APP_BAR_TOGGLE_SIZE,
  isCollapsed,
}) => {
  const layoutCssVars = getThemeLayoutCssVars(layoutPolicy);
  const { themeMode, showHeaderLogo, showHeaderWordmark } = useThemeEngine();
  const youtarrWordmark = useWordmarkSrc();
  const currentTheme = getThemeById(themeMode);
  const headerTrim = useHeaderTrim();

  const isMobile = layoutPolicy.breakpoint === 'mobile';
  const isLandscape = useMediaQuery('(orientation: landscape)');
  const isTopNav = layoutPolicy.navPlacement === 'top';
  const isInsetFrame = layoutPolicy.headerFrameMode === 'inset';
  const showLandscapeNavItems = isMobile && isLandscape;
  const usesInsetFrame = isInsetFrame && !showLandscapeNavItems;

  const showTopNavItems = (layoutPolicy.showDesktopNavItems && !isMobile) || showLandscapeNavItems;

  const headerHorizontalGutter = NAV_DRAWER_SECTION_BUTTON_GUTTER;
  const headerHorizontalPadding = isMobile
    ? currentTheme.headerBehavior.mobileHorizontalPadding
    : `${headerHorizontalGutter}px`;
  const headerInsetOffset = isMobile
    ? currentTheme.headerBehavior.mobileInsetOffset
    : 'var(--shell-gap)';

  const menuPaperStyle: React.CSSProperties = {
    overflowX: 'hidden',
    overflowY: 'auto',
    maxHeight: `calc(100dvh - ${HEADER_HEIGHT_DESKTOP}px)`,
    width: 'max-content',
    minWidth: 180,
    borderRadius: 'var(--layout-header-menu-radius)',
    border: 'var(--layout-header-menu-border)',
    backgroundColor: 'var(--layout-header-menu-background)',
    boxShadow: 'var(--layout-header-menu-shadow)',
    padding: '4px',
  };

  const headerStyle: React.CSSProperties = {
    position: 'fixed',
    backgroundColor: 'var(--layout-header-background)',
    backdropFilter: 'var(--layout-header-backdrop-filter)',
    border: 'var(--layout-header-border)',
    borderBottom: 'var(--layout-header-border-bottom)',
    borderTop: usesInsetFrame ? undefined : 'none',
    borderLeft: usesInsetFrame ? undefined : 'none',
    borderRight: usesInsetFrame ? undefined : 'none',
    boxShadow: 'none',
    backgroundImage: 'var(--layout-header-pattern)',
    backgroundSize: '24px 24px',
    color: 'var(--foreground)',
    zIndex: 1300,
    top: usesInsetFrame ? 'var(--shell-gap)' : 0,
    left: usesInsetFrame ? headerInsetOffset : 0,
    right: usesInsetFrame ? headerInsetOffset : 0,
    borderRadius: showLandscapeNavItems ? '0px' : 'var(--layout-header-border-radius)',
    overflow: 'visible',
    boxSizing: 'border-box',
  };

  const topRowGap = showLandscapeNavItems ? 10 : 16;

  // Tributary: on narrower windows the centered nav ran under the wordmark and the version label.
  // When it does not fit centered, the wordmark gives way and the nav starts right after the logo.
  const innerRef = useRef<HTMLDivElement>(null);
  const fullTitleRight = useRef(0);
  const [navOffset, setNavOffset] = useState<number | undefined>(undefined);
  const centersNav = showTopNavItems && !showLandscapeNavItems;
  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!centersNav || !inner || typeof ResizeObserver === 'undefined') {
      setNavOffset(undefined);
      return undefined;
    }
    const measure = () => {
      const [row, nav] = Array.from(inner.children) as HTMLElement[];
      const title = row?.querySelector<HTMLElement>('a[href="/"]');
      const actions = row?.lastElementChild;
      const box = inner.getBoundingClientRect();
      if (!nav || !title || !actions || box.width === 0) return;
      const titleRight = title.getBoundingClientRect().right - box.left;
      setNavOffset((current) => {
        if (current === undefined) fullTitleRight.current = titleRight;
        const mid = box.width / 2;
        const half = nav.offsetWidth / 2;
        const crowded = mid - half < fullTitleRight.current + 16
          || mid + half > actions.getBoundingClientRect().left - box.left - 16;
        return crowded ? Math.round(titleRight + 24) : undefined;
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    Array.from(inner.children).forEach((el) => observer.observe(el));
    const title = inner.querySelector('a[href="/"]');
    if (title) observer.observe(title);
    return () => observer.disconnect();
    // Measured again once the wordmark has given way, so the nav starts after the logo alone
  }, [centersNav, navOffset === undefined]);
  const showTitle = navOffset === undefined || !showHeaderLogo;
  const showWordmark = showHeaderWordmark && showTitle;
  const showTitleText = !showHeaderWordmark && showTitle;

  return (
    <header
      data-layout-contract-header
      data-layout-breakpoint={layoutPolicy.breakpoint}
      data-nav-placement={layoutPolicy.navPlacement}
      data-header-frame-mode={layoutPolicy.headerFrameMode}
      data-nav-container
      style={{
        ...(layoutCssVars as React.CSSProperties),
        ...headerStyle,
      }}
    >
      <div
        data-testid="nav-header-inner"
        ref={innerRef}
        style={{
          display: 'flex',
          flexDirection: showLandscapeNavItems ? 'column' : 'row',
          gap: showLandscapeNavItems ? 6 : 16,
          paddingLeft: headerHorizontalPadding,
          paddingRight: headerHorizontalPadding,
          paddingTop: showLandscapeNavItems ? 8 : 0,
          paddingBottom: showLandscapeNavItems ? 6 : 0,
          minHeight: showLandscapeNavItems ? 96 : 64,
          alignItems: showLandscapeNavItems ? 'stretch' : 'center',
          position: 'relative',
        }}
      >
        <Box
          className="flex items-center min-w-0"
          style={{
            width: '100%',
            gap: topRowGap,
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          {((!isMobile && !isTopNav) || (isMobile && layoutPolicy.showHeaderToggleOnMobile)) && (
            <IconButton
              className="pop-toggle"
              aria-label="toggle navigation"
              onClick={toggleDrawer}
              style={{
                width: 'var(--layout-header-toggle-width)',
                height: 'var(--layout-header-toggle-height)',
                borderRadius: 'var(--layout-header-toggle-radius)',
                color: 'var(--layout-header-toggle-color)',
                marginRight: isTopNav ? 8 : 0,
              }}
            >
              {layoutPolicy.headerToggleMode === 'collapse' ? (
                isCollapsed ? <ChevronRightIcon /> : <ChevronLeftIcon />
              ) : (
                <MenuIcon />
              )}
            </IconButton>
          )}

          <Box
            className="flex items-center min-w-0"
            style={{
              height: APP_BAR_TOGGLE_SIZE,
              flex: '1 1 auto',
              minWidth: 0,
              marginRight: showTopNavItems && !showLandscapeNavItems ? 32 : 0,
            }}
          >
            <RouterLink
              to="/"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: showHeaderLogo && showWordmark ? 5 : 0,
                marginLeft: 'var(--layout-header-title-inset)',
                textDecoration: 'none',
                minWidth: 0,
              }}
            >
              {showHeaderLogo && (
                <img
                  src="/logo192.png"
                  alt="Tributary logo"
                  style={{
                    width: showLandscapeNavItems ? 28 : 32,
                    height: showLandscapeNavItems ? 28 : 32,
                    flexShrink: 0,
                    objectFit: 'contain',
                  }}
                />
              )}
              {showWordmark ? (
                <img
                  src={youtarrWordmark}
                  alt={appName}
                  style={{
                    height: showLandscapeNavItems ? 35 : 40,
                    maxWidth: 'min(234px, 58.5vw)',
                    width: 'auto',
                    // Shrinks (scaling inside its box) when the actions need the room on phones.
                    flex: '0 1 auto',
                    minWidth: 0,
                    objectFit: 'contain',
                    display: 'block',
                  }}
                />
              ) : showTitleText && (
                <Typography
                  variant="h6"
                  style={{
                    fontWeight: 700,
                    fontFamily: 'var(--font-display)',
                    whiteSpace: 'nowrap',
                    height: '100%',
                    display: 'flex',
                    alignItems: 'center',
                    lineHeight: `${APP_BAR_TOGGLE_SIZE}px`,
                    fontSize: showLandscapeNavItems ? '1.1rem' : '1.35rem',
                    color: 'var(--foreground)',
                    textDecoration: 'none',
                    cursor: 'pointer',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  } as React.CSSProperties}
                >
                  {appName}
                </Typography>
              )}
            </RouterLink>
          </Box>

          {!showTopNavItems && <Box className="flex-1" />}

          <NavHeaderActions
            layoutPolicy={layoutPolicy}
            token={token}
            isPlatformManaged={isPlatformManaged}
            versionLabel={versionLabel}
            updateAvailable={updateAvailable}
            updateTooltip={updateTooltip}
            ytDlpUpdateAvailable={ytDlpUpdateAvailable}
            ytDlpUpdateTooltip={ytDlpUpdateTooltip}
            onLogout={onLogout}
            isMobile={isMobile}
            showLandscapeNavItems={showLandscapeNavItems}
            showTopNavItems={showTopNavItems}
          />
        </Box>

        {showTopNavItems && (
          <NavHeaderTopItems
            navItems={navItems}
            showLandscapeNavItems={showLandscapeNavItems}
            menuPaperStyle={menuPaperStyle}
            offsetLeft={navOffset}
          />
        )}
      </div>
      {headerTrim && <HeaderTrim trim={headerTrim} />}
    </header>
  );
};
