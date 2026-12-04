import React from 'react';
import { Tab, Tabs, Typography } from '../../ui';
import { ChannelTabType, TabDownloadStatsByTab } from '../../../types/Channel';
import { getTabLabel, getTabMediaType } from '../../../utils/channelTabs';
import TabDownloadProgress from './TabDownloadProgress';

interface ChannelVideosTabsProps {
  availableTabs: string[];
  selectedTab: string | null;
  // The channel's auto-download setting: comma separated media types.
  autoDownloadTabs?: string;
  tabStats: TabDownloadStatsByTab | null;
  isMobile: boolean;
  onChange: (event: React.SyntheticEvent, newTab: string | number) => void;
}

function ChannelVideosTabs({
  availableTabs,
  selectedTab,
  autoDownloadTabs,
  tabStats,
  isMobile,
  onChange,
}: ChannelVideosTabsProps) {
  const autoDownloadMediaTypes = autoDownloadTabs
    ? autoDownloadTabs.split(',').map((mediaType) => mediaType.trim())
    : [];

  const renderTabLabel = (tabType: string) => {
    const label = getTabLabel(tabType);
    const mediaType = getTabMediaType(tabType);
    const autoDownloads = mediaType !== undefined && autoDownloadMediaTypes.includes(mediaType);
    return (
      <div className="flex flex-col items-center gap-1">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Typography variant="caption" style={{ fontWeight: 700, color: 'inherit' }}>
            {label}
          </Typography>
          <div
            style={{
              width: 12,
              height: 12,
              borderRadius: '50%',
              backgroundColor: autoDownloads ? 'var(--success)' : 'transparent',
              border: autoDownloads ? '2px solid var(--success)' : '1.5px solid var(--border-strong)',
              transition: 'all 200ms ease',
              display: 'inline-block',
              boxShadow: autoDownloads ? 'var(--tab-dot-glow, 0 0 8px rgba(34,197,94,0.4))' : 'none',
            }}
            title={autoDownloads ? 'Auto-download enabled' : 'Auto-download disabled'}
          />
        </div>
        <TabDownloadProgress label={label} stats={tabStats?.[tabType as ChannelTabType]} />
      </div>
    );
  };

  return (
    // Leads the list's command row: across the top on a phone, before the search on wider screens.
    <div data-tab-strip style={isMobile ? { margin: '0 -10px' } : { flex: '0 0 auto' }}>
      <Tabs
        value={selectedTab || 'videos'}
        onChange={onChange}
        variant={isMobile ? 'fullWidth' : 'standard'}
        aria-label="channel video tabs"
      >
        {availableTabs.map((tab) => (
          <Tab key={tab} label={renderTabLabel(tab)} value={tab} />
        ))}
      </Tabs>
    </div>
  );
}

export default ChannelVideosTabs;
