import React, { useRef } from 'react';
import { siteLabelForUrl, supportedSitesText } from '../../../platforms'; // Tributary
import { Button, CircularProgress, Grid, TextField, Typography } from '../../ui';
import { Add as AddIcon, Clear as ClearIcon, Upload as UploadIcon } from '../../../lib/icons';
import { SubscriptionsFilterValue } from './SubscriptionsFilter';

interface SubscriptionAddBarProps {
  mode: SubscriptionsFilterValue;
  url: string;
  onUrlChange: (value: string) => void;
  // Searches online now instead of after the typing pause
  onSearchNow: () => void;
  onAddPlaylist: () => void;
  onImport: () => void;
  isAddingChannel: boolean;
  // The link being looked up, when it is not the typed text (a result's Subscribe)
  lookupUrl?: string | null;
}

const MODE_COPY: Record<SubscriptionsFilterValue, { label: string; placeholder: string }> = {
  channels: { label: 'Search or add a channel', placeholder: `Channel name, link (${supportedSitesText()}) or @handle` }, // Tributary: every site is searched
  playlists: { label: 'Add a new playlist', placeholder: 'Paste a playlist URL' },
};

const SubscriptionAddBar: React.FC<SubscriptionAddBarProps> = ({
  mode,
  url,
  onUrlChange,
  onSearchNow,
  onAddPlaylist,
  onImport,
  isAddingChannel,
  lookupUrl,
}) => {
  const isChannels = mode === 'channels';
  const isEmpty = !url.trim();
  const isLookingUp = isChannels && isAddingChannel;
  const { label, placeholder } = MODE_COPY[mode];
  const inputRef = useRef<HTMLInputElement>(null);

  const clear = () => {
    onUrlChange('');
    inputRef.current?.focus();
  };

  const submit = () => {
    if (isEmpty) return;
    if (!isChannels) {
      onAddPlaylist();
      return;
    }
    onSearchNow();
  };

  return (
    <Grid container spacing={2} alignItems="center" className="mb-2 md:mb-4">
      <Grid item xs={12} md={8}>
        <TextField
          ref={inputRef}
          spellCheck={false}
          fullWidth
          size="small"
          label={label}
          placeholder={placeholder}
          value={url}
          onChange={(e) => onUrlChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              submit();
            }
          }}
          disabled={isLookingUp}
          InputProps={{
            endAdornment: !isEmpty && !isLookingUp ? (
              <button
                type="button"
                aria-label="Clear"
                onClick={clear}
                className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0.5 text-muted-foreground hover:text-foreground"
              >
                <ClearIcon size={16} />
              </button>
            ) : undefined,
          }}
        />
      </Grid>
      <Grid item xs={12} md={4}>
        <Grid container spacing={1.5}>
          {isChannels ? (
            <Grid item xs={12}>
              <Button
                fullWidth
                variant="outlined"
                startIcon={<UploadIcon />}
                onClick={onImport}
              >
                Import
              </Button>
            </Grid>
          ) : (
            <Grid item xs={12}>
              <Button
                fullWidth
                variant="contained"
                startIcon={<AddIcon />}
                onClick={onAddPlaylist}
                disabled={isEmpty}
              >
                Playlist
              </Button>
            </Grid>
          )}
        </Grid>
      </Grid>
      {isChannels && isAddingChannel && (
        <Grid item xs={12}>
          <div role="status" className="flex items-center gap-2">
            <CircularProgress size={14} />
            <Typography variant="body2" color="text.secondary">
              Looking up channel on {siteLabelForUrl(lookupUrl || url)}... this can take a few seconds.
            </Typography>
          </div>
        </Grid>
      )}
    </Grid>
  );
};

export default SubscriptionAddBar;
