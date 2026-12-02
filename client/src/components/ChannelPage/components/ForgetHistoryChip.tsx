import React, { useEffect, useState } from 'react';
import { Chip } from '../../ui';
import { RotateCcw } from '../../../lib/icons';
import { SHARED_THEMED_CHIP_SMALL_STYLE } from '../../shared/chipStyles';

// How long the confirm state waits for the second tap.
const CONFIRM_WINDOW_MS = 4000;

interface ForgetHistoryChipProps {
  youtubeId: string;
  onForget: (youtubeId: string) => Promise<void> | void;
}

// A video still in the download archive with no file: channel downloads skip
// it. The first tap asks, the second frees it so it downloads again.
function ForgetHistoryChip({ youtubeId, onForget }: ForgetHistoryChipProps) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return undefined;
    const timer = setTimeout(() => setArmed(false), CONFIRM_WINDOW_MS);
    return () => clearTimeout(timer);
  }, [armed]);

  const handleClick = async (event: React.MouseEvent<HTMLElement>) => {
    // The row underneath opens the video or toggles its selection.
    event.stopPropagation();
    event.preventDefault();
    if (!armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    try {
      await onForget(youtubeId);
    } finally {
      setBusy(false);
      setArmed(false);
    }
  };

  return (
    <Chip
      icon={<RotateCcw size={12} />}
      label={armed ? 'Forget? Tap again' : 'Skipped'}
      size="small"
      color={armed ? 'warning' : 'default'}
      variant="outlined"
      disabled={busy}
      onClick={handleClick}
      onBlur={() => setArmed(false)}
      title={armed
        ? 'Tap again to forget that this video was downloaded'
        : 'Marked as downloaded, so channel downloads skip it. Tap twice to forget that, so it downloads again.'}
      aria-label={armed
        ? 'Confirm: forget that this video was downloaded'
        : 'Skipped by channel downloads. Tap twice to forget that it was downloaded.'}
      style={{ ...SHARED_THEMED_CHIP_SMALL_STYLE, flex: '0 0 auto' }}
    />
  );
}

export default ForgetHistoryChip;
