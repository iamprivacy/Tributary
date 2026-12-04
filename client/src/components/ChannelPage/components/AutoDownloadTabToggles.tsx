import React from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Warning as WarningIcon } from '../../../lib/icons';
import AutoDownloadChips from '../../Subscriptions/components/chips/AutoDownloadChips';
import { AutoDownloadToggleNotice } from '../hooks/useAutoDownloadTabToggle';
import UndoSnackbar from './UndoSnackbar';

// Per-channel tabs only run while the global Automatic Downloads switch (Core settings) is on.
const GLOBAL_AUTO_DOWNLOAD_SETTINGS_PATH = '/settings/core';

// Display only: the save state comes from useAutoDownloadTabToggle in the page,
// which stays mounted while this unmounts for loading or a layout switch.
interface AutoDownloadTabTogglesProps {
  availableTabs: string;
  enabledTabs: string | undefined;
  isMobile: boolean;
  globalAutoDownloadOff: boolean;
  saving: boolean;
  notice: AutoDownloadToggleNotice | null;
  onToggle: (tab: string, enabled: boolean) => void;
  onUndo: () => void;
  onDismissNotice: () => void;
}

function AutoDownloadTabToggles({
  availableTabs,
  enabledTabs,
  isMobile,
  globalAutoDownloadOff,
  saving,
  notice,
  onToggle,
  onUndo,
  onDismissNotice,
}: AutoDownloadTabTogglesProps) {
  return (
    <>
      <AutoDownloadChips
        availableTabs={availableTabs}
        autoDownloadTabs={enabledTabs}
        isMobile={isMobile}
        onToggle={onToggle}
        toggleDisabled={saving}
      />
      {/* Plain text on mobile: a link right under the toggles is too easy to tap by accident. */}
      {globalAutoDownloadOff && isMobile && (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground mt-1">
          <WarningIcon size={12} className="text-warning shrink-0" />
          Automatic downloads are off in Settings
        </span>
      )}
      {globalAutoDownloadOff && !isMobile && (
        <RouterLink
          to={GLOBAL_AUTO_DOWNLOAD_SETTINGS_PATH}
          title="Turn on Automatic downloads in Core settings for these tabs to download on schedule"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
        >
          <WarningIcon size={12} className="text-warning shrink-0" />
          Automatic downloads are off
        </RouterLink>
      )}
      <UndoSnackbar
        notice={notice}
        canUndo={notice?.undoValue !== undefined}
        busy={saving}
        onUndo={onUndo}
        onDismiss={onDismissNotice}
      />
    </>
  );
}

export default AutoDownloadTabToggles;
