import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import '@testing-library/jest-dom';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { NavHeader } from '../NavHeader';
import { useHeaderTrim } from '../HeaderTrim/useHeaderTrim';
import { ThemeEngineProvider } from '../../../contexts/ThemeEngineContext';
import { TooltipProvider } from '../../ui/tooltip';
import { getThemeById, resolveThemeLayoutPolicy } from '../../../themes';

jest.mock('../StorageHeaderWidget', () => ({
  StorageHeaderWidget: () => <div data-testid="storage-header-widget" />,
}));

jest.mock('../DownloadActivityIndicator', () => ({
  DownloadActivityIndicator: () => (
    <div data-testid="download-activity-indicator" />
  ),
}));

jest.mock('../ScheduledTaskIndicator', () => ({
  ScheduledTaskIndicator: () => <div data-testid="scheduled-task-indicator" />,
}));

jest.mock('../HeaderTrim/useHeaderTrim', () => ({
  useHeaderTrim: jest.fn(),
}));

const mockUseHeaderTrim = useHeaderTrim as jest.MockedFunction<typeof useHeaderTrim>;

const NAV_ITEMS = [
  {
    key: 'channels',
    label: 'Channels',
    icon: <span>ChannelsIcon</span>,
    to: '/channels',
  },
];

type NavHeaderProps = React.ComponentProps<typeof NavHeader>;

const BASE_PROPS: NavHeaderProps = {
  appName: 'Tributary',
  layoutPolicy: resolveThemeLayoutPolicy(getThemeById('linear'), 'desktop'),
  navItems: NAV_ITEMS,
  token: 'test-token',
  isPlatformManaged: false,
  versionLabel: 'v1.59.0 • yt-dlp: 2025.09.23',
  updateAvailable: false,
  updateTooltip: undefined,
  ytDlpUpdateAvailable: false,
  ytDlpUpdateTooltip: undefined,
  onLogout: jest.fn(),
  toggleDrawer: jest.fn(),
  APP_BAR_TOGGLE_SIZE: 44,
  isCollapsed: false,
};

function CurrentPath() {
  const location = useLocation();
  return <div data-testid="current-path">{location.pathname}</div>;
}

function renderHeader(overrides: Partial<NavHeaderProps> = {}) {
  return render(
    <MemoryRouter initialEntries={['/channels']}>
      <ThemeEngineProvider>
        <TooltipProvider>
          <NavHeader {...BASE_PROPS} {...overrides} />
          <CurrentPath />
        </TooltipProvider>
      </ThemeEngineProvider>
    </MemoryRouter>
  );
}

function setMatchMedia({
  isLandscape = false,
  isWideDesktop = true,
}: { isLandscape?: boolean; isWideDesktop?: boolean } = {}) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches:
        query === '(orientation: landscape)'
          ? isLandscape
          : query === '(min-width: 1000px)'
            ? isWideDesktop
            : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

describe('NavHeader shared update indicator', () => {
  beforeEach(() => {
    localStorage.clear();
    setMatchMedia();
  });

  it('renders a single shared update indicator when both Tributary and yt-dlp need updates', async () => {
    const user = userEvent.setup();

    renderHeader({
      updateAvailable: true,
      updateTooltip: 'New version (v1.60.0) available! Pull the new image to update.',
      ytDlpUpdateAvailable: true,
      ytDlpUpdateTooltip: 'yt-dlp update available (2025.10.01). Go to Settings > YT-DLP to update.',
    });

    const sharedIndicator = screen.getByRole('button', { name: /tributary and yt-dlp updates available/i });
    expect(sharedIndicator).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /yt-dlp update available/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new version available/i })).not.toBeInTheDocument();

    await user.hover(sharedIndicator);

    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent(/Tributary: New version \(v1.60.0\) available!/i);
    expect(tooltip).toHaveTextContent(/yt-dlp: yt-dlp update available \(2025.10.01\)\./i);
  });

  it('adds left spacing before the title in top-nav themes', () => {
    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('flat'), 'desktop') });

    const header = screen.getByRole('banner') as HTMLElement;
    const titleLink = screen.getByRole('link', { name: /tributary logo tributary/i });
    expect(header.style.getPropertyValue('--layout-header-title-inset')).toBe('12px');
    expect(titleLink).toHaveStyle({ marginLeft: 'var(--layout-header-title-inset)' });
  });

  it('renders section icons in top-nav theme buttons when enabled', () => {
    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('flat'), 'desktop') });

    const channelsLink = screen.getByRole('link', { name: 'Channels' });
    expect(within(channelsLink).getByText('ChannelsIcon')).toBeInTheDocument();
  });

  it('lists grouped sub-items under their group headings in the top-nav menu', async () => {
    const user = userEvent.setup();
    renderHeader({
      navItems: [
        ...NAV_ITEMS,
        {
          key: 'settings',
          label: 'Settings',
          icon: <span>SettingsIcon</span>,
          to: '/settings',
          subItems: [
            { key: 'core', label: 'Core', to: '/settings/core', group: 'Downloads & library' },
            { key: 'cookies', label: 'Cookies', to: '/settings/cookies', group: 'Downloads & library' },
            { key: 'plex', label: 'Plex', to: '/settings/plex', group: 'Media servers' },
          ],
        },
      ],
    });

    await user.hover(screen.getByRole('link', { name: /Settings$/ }));

    const downloads = screen.getByRole('group', { name: 'Downloads & library' });
    expect(within(downloads).getAllByRole('link').map((link) => link.getAttribute('href')))
      .toEqual(['/settings/core', '/settings/cookies']);
    const servers = screen.getByRole('group', { name: 'Media servers' });
    expect(within(servers).getByRole('link', { name: 'Plex' })).toHaveAttribute('href', '/settings/plex');
  });

  it('lists sub-items without a group as a plain top-nav menu', async () => {
    const user = userEvent.setup();
    renderHeader({
      navItems: [{
        key: 'downloads',
        label: 'Downloads',
        icon: <span>DownloadsIcon</span>,
        to: '/downloads',
        subItems: [
          { key: 'download-manual', label: 'Manual Download', to: '/downloads/manual' },
          { key: 'download-activity', label: 'Activity', to: '/downloads/activity' },
        ],
      }],
    });

    await user.hover(screen.getByRole('link', { name: /Downloads$/ }));

    expect(screen.getByRole('link', { name: 'Activity' })).toHaveAttribute('href', '/downloads/activity');
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('hides section icons in top-nav theme buttons when disabled', () => {
    localStorage.setItem('uiSectionIconsVisible:material', 'false');

    renderHeader();

    const channelsLink = screen.getByRole('link', { name: 'Channels' });
    expect(within(channelsLink).queryByText('ChannelsIcon')).not.toBeInTheDocument();
  });

  it('uses the shared indicator for a yt-dlp-only update on the playful theme', () => {
    localStorage.setItem('uiThemeMode', 'playful');

    renderHeader({
      layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'desktop'),
      updateAvailable: false,
      ytDlpUpdateAvailable: true,
      ytDlpUpdateTooltip: 'yt-dlp update available (2025.10.01). Go to Settings > YT-DLP to update.',
    });

    expect(screen.getByRole('button', { name: /yt-dlp update available/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new version available/i })).not.toBeInTheDocument();
  });

  it('keeps the playful header fully framed instead of removing the top border', () => {
    localStorage.setItem('uiThemeMode', 'playful');

    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'mobile') });

    const header = screen.getByRole('banner') as HTMLElement;

    expect(header.dataset.headerFrameMode).toBe('inset');
    expect(header.style.getPropertyValue('--layout-header-border')).toBe('var(--appbar-border)');
    expect(header.style.boxShadow).toBe('none');
    expect(header.style.borderTop).toBe('');
    expect(header.style.borderLeft).toBe('');
    expect(header.style.borderRight).toBe('');
  });

  it('shows direct section navigation in mobile landscape without rendering a menu toggle', () => {
    setMatchMedia({ isLandscape: true });

    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'mobile') });

    expect(screen.getByRole('link', { name: 'Channels' })).toBeInTheDocument();
    expect(screen.queryByLabelText(/toggle navigation/i)).not.toBeInTheDocument();
  });

  it('renders the storage widget in the playful mobile header', () => {
    localStorage.setItem('uiThemeMode', 'playful');

    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'mobile') });

    expect(screen.getByTestId('storage-header-widget')).toBeInTheDocument();
  });

  it('renders the download activity indicator in the desktop header actions', () => {
    renderHeader();

    expect(screen.getByTestId('download-activity-indicator')).toBeInTheDocument();
  });

  it('renders the scheduled task indicator in the header actions', () => {
    renderHeader();

    expect(screen.getByTestId('scheduled-task-indicator')).toBeInTheDocument();
  });

  it.each(['playful', 'linear', 'flat'] as const)(
    'shows the support heart in the %s desktop header',
    (themeId) => {
      localStorage.setItem('uiThemeMode', themeId);

      renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById(themeId), 'desktop') });

      expect(screen.getByRole('link', { name: /buy me a coffee/i })).toBeInTheDocument();
    }
  );

  it('links the support heart to Buy Me a Coffee in a new tab', () => {
    renderHeader();

    const link = screen.getByRole('link', { name: /buy me a coffee/i });
    expect(link).toHaveAttribute('href', 'https://buymeacoffee.com/iamprivacy');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it.each(['playful', 'linear', 'flat'] as const)(
    'leaves the support heart out of the %s desktop header below 1000px wide',
    (themeId) => {
      setMatchMedia({ isWideDesktop: false });
      localStorage.setItem('uiThemeMode', themeId);

      renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById(themeId), 'desktop') });

      expect(screen.queryByRole('link', { name: /buy me a coffee/i })).not.toBeInTheDocument();
    }
  );

  it('leaves the support heart out of the mobile header', () => {
    localStorage.setItem('uiThemeMode', 'playful');

    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'mobile') });

    expect(screen.queryByRole('link', { name: /buy me a coffee/i })).not.toBeInTheDocument();
  });

  it('leaves the support heart out when signed out', () => {
    renderHeader({ token: null });

    expect(screen.queryByRole('link', { name: /buy me a coffee/i })).not.toBeInTheDocument();
  });

  it('renders the download activity indicator in the playful mobile header', () => {
    localStorage.setItem('uiThemeMode', 'playful');

    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'mobile') });

    expect(screen.getByTestId('download-activity-indicator')).toBeInTheDocument();
  });

  it('renders the header wordmark 30 percent larger across themes', () => {
    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('flat'), 'desktop') });

    const wordmark = screen.getByRole('img', { name: 'Tributary' });

    expect(wordmark).toHaveStyle({
      height: '40px',
      maxWidth: 'min(234px, 58.5vw)',
    });
  });

  it('aligns header left/right padding with content window on mobile playful theme', () => {
    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('playful'), 'mobile') });

    const headerInner = screen.getByTestId('nav-header-inner');

    // On mobile playful, header should use 4px padding to match contentPadding: '8px 4px'
    const computedStyle = window.getComputedStyle(headerInner);
    expect(computedStyle.paddingLeft).toBe('4px');
    expect(computedStyle.paddingRight).toBe('4px');
  });

  it('renders no header trim when none is active', () => {
    renderHeader();

    expect(screen.queryByTestId('header-trim')).not.toBeInTheDocument();
  });

  it('renders the active header trim', () => {
    mockUseHeaderTrim.mockReturnValue('halloween');

    renderHeader();

    expect(screen.getByTestId('header-trim')).toHaveAttribute('data-trim', 'halloween');
  });
});
/* eslint-disable testing-library/no-node-access -- the fake layout has to find the header's own boxes */
describe('NavHeader centered nav on narrow windows', () => {
  // Fake layout: the header is `width` wide, the title ends at 211 (16 once the wordmark gives way),
  // the actions start 148px from the right and the nav is 523px wide.
  function mockLayout(width: number) {
    const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 64, width: right - left, height: 64, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
    const isInner = (el: Element) => el.getAttribute('data-testid') === 'nav-header-inner';
    const rectSpy = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (isInner(this)) return rect(0, width);
      if (this.getAttribute('href') === '/') return rect(16, this.querySelector('img[alt="Tributary"]') ? 211 : 48);
      if (this.parentElement?.parentElement && isInner(this.parentElement.parentElement) && !this.nextElementSibling) {
        return rect(width - 148, width);
      }
      return rect(0, 0);
    });
    const widthSpy = jest.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.parentElement && isInner(this.parentElement) && this.previousElementSibling ? 523 : 0;
    });
    return () => { rectSpy.mockRestore(); widthSpy.mockRestore(); };
  }

  beforeEach(() => {
    localStorage.setItem('uiThemeMode', 'material');
  });

  it('keeps the wordmark and centers the nav when there is room', () => {
    const restore = mockLayout(1300);
    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('material'), 'desktop') });

    expect(screen.getByRole('img', { name: 'Tributary' })).toBeInTheDocument();
    restore();
  });

  it('drops the wordmark and starts the nav after the logo when centering would overlap', () => {
    const restore = mockLayout(800);
    renderHeader({ layoutPolicy: resolveThemeLayoutPolicy(getThemeById('material'), 'desktop') });

    expect(screen.queryByRole('img', { name: 'Tributary' })).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Tributary logo' })).toBeInTheDocument();
    const nav = screen.getByTestId('nav-header-inner').children[1] as HTMLElement;
    expect(nav.style.transform).toBe('');
    expect(nav.style.left).toBe('72px');
    restore();
  });
});
/* eslint-enable testing-library/no-node-access */
