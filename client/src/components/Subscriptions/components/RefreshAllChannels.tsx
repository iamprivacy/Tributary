import React from 'react';
import { Button, Typography } from '../../ui';
import NebulaProgress from '../../DownloadManager/NebulaProgress';
import { Refresh as RefreshIcon } from '../../../lib/icons';
import { useRefreshAllChannels } from '../../../hooks/useRefreshAllChannels';

interface RefreshAllChannelsProps {
  token: string | null;
}

const RefreshAllChannels: React.FC<RefreshAllChannelsProps> = ({ token }) => {
  const { status, error, start, cancel } = useRefreshAllChannels(token);
  const running = status.status === 'running';
  const total = status.total ?? 0;
  const done = status.done ?? 0;
  const failed = status.failed ?? 0;

  let text = '';
  if (error) {
    text = error;
  } else if (running) {
    const now = status.current && status.current.length > 0 ? `, now ${status.current.join(', ')}` : '';
    text = `Refreshing channels: ${done} of ${total}${now}`;
  } else if (status.status === 'complete' || status.status === 'cancelled') {
    const verb = status.status === 'cancelled' ? 'Stopped' : 'Refreshed';
    const found = status.newVideos ?? 0;
    text = `${verb} ${done} of ${total} channels, ${found} new video${found === 1 ? '' : 's'}`
      + (failed > 0 ? `, ${failed} failed` : '')
      + (status.throttled ? '. YouTube is limiting this server, so the rest were left for later.' : '');
  } else if (status.status === 'failed') {
    text = 'The refresh could not start.';
  }

  return (
    <div style={{ marginBottom: 12 }} data-testid="refresh-all-channels">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Button
          variant="outlined"
          size="small"
          startIcon={<RefreshIcon size={16} />}
          onClick={() => void start()}
          disabled={running || !token}
        >
          Refresh all
        </Button>
        {running && (
          <Button variant="ghost" size="small" onClick={() => void cancel()}>
            Stop
          </Button>
        )}
        {text && (
          <Typography variant="body2" color="text.secondary" role="status">
            {text}
          </Typography>
        )}
      </div>
      {running && total > 0 && (
        <NebulaProgress variant="filling" value={(done / total) * 100} thin style={{ marginTop: 6 }} />
      )}
    </div>
  );
};

export default RefreshAllChannels;
