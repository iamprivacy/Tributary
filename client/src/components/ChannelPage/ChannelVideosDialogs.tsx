import React from 'react';
import { Snackbar, Alert } from '../ui';
import DownloadSettingsDialog from '../DownloadManager/ManualDownload/DownloadSettingsDialog';
import DeleteVideosDialog from '../shared/DeleteVideosDialog';
import { DownloadSettings } from '../DownloadManager/ManualDownload/types';

export interface ChannelVideosDialogsProps {
  token: string | null;
  downloadDialogOpen: boolean;
  deleteDialogOpen: boolean;
  fetchAllError: string | null;
  mobileTooltip: string | null;
  successMessage: string | null;
  errorMessage: string | null;
  videoCount: number;
  missingVideoCount: number;
  selectedForDeletion: number;
  defaultResolution: string;
  defaultResolutionSource: 'channel' | 'global';
  defaultAudioFormat?: string | null;
  defaultAudioFormatSource?: 'channel' | 'global';
  defaultProtect?: boolean;
  selectedTab: string;
  // The site the channel is on (YouTube, Rumble, ...)
  siteLabel?: string;
  onDownloadDialogClose: () => void;
  onDownloadConfirm: (settings: DownloadSettings | null) => void;
  onDeleteCancel: () => void;
  onDeleteConfirm: () => void;
  onFetchAllErrorClose: () => void;
  onMobileTooltipClose: () => void;
  onSuccessMessageClose: () => void;
  onErrorMessageClose: () => void;
}

function ChannelVideosDialogs({
  token,
  downloadDialogOpen,
  deleteDialogOpen,
  fetchAllError,
  mobileTooltip,
  successMessage,
  errorMessage,
  videoCount,
  missingVideoCount,
  selectedForDeletion,
  defaultResolution,
  defaultResolutionSource,
  defaultAudioFormat,
  defaultAudioFormatSource,
  defaultProtect,
  selectedTab,
  siteLabel = 'YouTube',
  onDownloadDialogClose,
  onDownloadConfirm,
  onDeleteCancel,
  onDeleteConfirm,
  onFetchAllErrorClose,
  onMobileTooltipClose,
  onSuccessMessageClose,
  onErrorMessageClose,
}: ChannelVideosDialogsProps) {
  return (
    <>
      {/* Download Settings Dialog */}
      <DownloadSettingsDialog
        siteLabels={[siteLabel]}
        open={downloadDialogOpen}
        onClose={onDownloadDialogClose}
        onConfirm={onDownloadConfirm}
        videoCount={videoCount}
        missingVideoCount={missingVideoCount}
        defaultResolution={defaultResolution}
        defaultResolutionSource={defaultResolutionSource}
        defaultAudioFormat={defaultAudioFormat}
        defaultAudioFormatSource={defaultAudioFormatSource}
        defaultProtect={defaultProtect}
        mode="manual"
        token={token}
      />

      {/* Delete Confirmation Dialog */}
      <DeleteVideosDialog
        open={deleteDialogOpen}
        onClose={onDeleteCancel}
        onConfirm={onDeleteConfirm}
        videoCount={selectedForDeletion}
      />

      {/* Fetch All Error Snackbar */}
      <Snackbar
        open={fetchAllError !== null}
        autoHideDuration={6000}
        onClose={onFetchAllErrorClose}
      >
        <Alert onClose={onFetchAllErrorClose} severity="error">
          {fetchAllError}
        </Alert>
      </Snackbar>

      {/* Mobile Tooltip Snackbar */}
      <Snackbar
        open={mobileTooltip !== null}
        onClose={onMobileTooltipClose}
      >
        <Alert onClose={onMobileTooltipClose} severity="info">
          {mobileTooltip}
        </Alert>
      </Snackbar>

      {/* Success Message Snackbar */}
      <Snackbar
        open={successMessage !== null}
        autoHideDuration={6000}
        onClose={onSuccessMessageClose}
      >
        <Alert onClose={onSuccessMessageClose} severity="success">
          {successMessage}
        </Alert>
      </Snackbar>

      {/* Error Message Snackbar */}
      <Snackbar
        open={errorMessage !== null}
        autoHideDuration={6000}
        onClose={onErrorMessageClose}
      >
        <Alert onClose={onErrorMessageClose} severity="error">
          {errorMessage}
        </Alert>
      </Snackbar>
    </>
  );
}

export default ChannelVideosDialogs;
