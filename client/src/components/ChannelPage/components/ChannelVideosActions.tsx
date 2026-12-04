import React, { useState } from 'react';
import { Button, Menu, MenuItem } from '../../ui';
import { Download as DownloadIcon, RefreshCw as RefreshIcon, ListChecks, ChevronDown } from '../../../lib/icons';
import { intentStyles } from '../../../utils/intentStyles';

interface ChannelVideosActionsProps {
  isMobile: boolean;
  // Any fetch of the tab is running; it blocks Load more and Download all.
  isFetching: boolean;
  loadingMore: boolean;
  // Ticked videos that can be downloaded: Download all becomes Download N.
  selectedCount: number;
  canSelectPending: boolean;
  canSelectDownloaded: boolean;
  onSelectPending: () => void;
  onSelectDownloaded: () => void;
  onLoadMore: () => void;
  onDownloadAll: () => void;
  onDownloadSelected: () => void;
}

/** The command row's actions: pick videos, look for more, download. */
function ChannelVideosActions({
  isMobile, isFetching, loadingMore, selectedCount, canSelectPending, canSelectDownloaded,
  onSelectPending, onSelectDownloaded, onLoadMore, onDownloadAll, onDownloadSelected,
}: ChannelVideosActionsProps) {
  const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
  const pick = (action: () => void) => () => {
    setMenuAnchor(null);
    action();
  };
  const loadMoreLabel = loadingMore ? 'Loading...' : 'Load more';

  return (
    <>
      <Button
        variant="outlined"
        size="small"
        color="inherit"
        startIcon={<ListChecks size={16} />}
        endIcon={<ChevronDown size={14} />}
        onClick={(e: React.MouseEvent<HTMLElement>) => setMenuAnchor(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={menuAnchor !== null}
        disabled={!canSelectPending && !canSelectDownloaded}
        className={intentStyles.base}
        data-testid="channel-select-menu-button"
      >
        Select
      </Button>
      <Menu anchorEl={menuAnchor} open={menuAnchor !== null} onClose={() => setMenuAnchor(null)}>
        <MenuItem onClick={pick(onSelectPending)} disabled={!canSelectPending}>Every video not downloaded</MenuItem>
        <MenuItem onClick={pick(onSelectDownloaded)} disabled={!canSelectDownloaded}>Every downloaded video</MenuItem>
      </Menu>
      <Button
        variant="outlined"
        size="small"
        color="inherit"
        onClick={onLoadMore}
        disabled={isFetching}
        startIcon={isMobile ? undefined : <RefreshIcon size={16} />}
        className={intentStyles.base}
        title="Look for more of this tab's videos"
        aria-label={loadMoreLabel}
        data-testid="channel-refresh-button"
      >
        {/* A phone's row has room for its icon only */}
        {isMobile ? <RefreshIcon size={16} className={loadingMore ? 'animate-spin' : undefined} /> : loadMoreLabel}
      </Button>
      {/* On a phone the download button gets its own full-width row: see ChannelVideosDownloadButton */}
      {!isMobile && (
        <ChannelVideosDownloadButton
          isFetching={isFetching}
          selectedCount={selectedCount}
          onDownloadAll={onDownloadAll}
          onDownloadSelected={onDownloadSelected}
        />
      )}
    </>
  );
}

export function ChannelVideosDownloadButton({
  isFetching, selectedCount, onDownloadAll, onDownloadSelected, fullWidth = false,
}: {
  isFetching: boolean;
  selectedCount: number;
  onDownloadAll: () => void;
  onDownloadSelected: () => void;
  fullWidth?: boolean;
}) {
  const selected = selectedCount > 0;
  return (
    <Button
      variant="contained"
      color="primary"
      size={fullWidth ? 'medium' : 'small'}
      fullWidth={fullWidth}
      onClick={selected ? onDownloadSelected : onDownloadAll}
      disabled={!selected && isFetching}
      startIcon={<DownloadIcon size={16} />}
      data-testid="channel-download-all-button"
    >
      {selected ? `Download ${selectedCount}` : 'Download all'}
    </Button>
  );
}

export default ChannelVideosActions;
