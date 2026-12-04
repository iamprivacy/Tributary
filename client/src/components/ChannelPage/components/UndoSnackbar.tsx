import React from 'react';
import { Alert, Button, Snackbar } from '../../ui';
import type { LucideIcon } from 'lucide-react';
import {
  CheckCircleOutline as CheckCircleIcon,
  ErrorOutline as ErrorIcon,
  Warning as WarningIcon,
} from '../../../lib/icons';

export type UndoSnackbarSeverity = 'success' | 'warning' | 'error';

const NOTICE_AUTO_HIDE_MS = 5000;
const ERROR_AUTO_HIDE_MS = 8000;
const NOTICE_ICON: Record<UndoSnackbarSeverity, { Icon: LucideIcon; color: string }> = {
  success: { Icon: CheckCircleIcon, color: 'text-success' },
  warning: { Icon: WarningIcon, color: 'text-warning' },
  error: { Icon: ErrorIcon, color: 'text-destructive' },
};

interface UndoSnackbarProps {
  notice: { message: string; severity: UndoSnackbarSeverity } | null;
  canUndo: boolean;
  // A save is running: Undo waits for it.
  busy: boolean;
  onUndo: () => void;
  onDismiss: () => void;
}

/** What a change did, with an Undo while it can still be taken back. */
function UndoSnackbar({ notice, canUndo, busy, onUndo, onDismiss }: UndoSnackbarProps) {
  const { Icon, color } = NOTICE_ICON[notice?.severity ?? 'success'];
  return (
    // Keyed by message so a follow-up change restarts the auto-hide timer.
    <Snackbar
      key={notice ? `${notice.severity}:${notice.message}` : 'none'}
      open={notice !== null}
      autoHideDuration={notice?.severity === 'error' ? ERROR_AUTO_HIDE_MS : NOTICE_AUTO_HIDE_MS}
      onClose={onDismiss}
    >
      {/* The snackbar surface overrides the alert's colors, so the icon carries the severity color. */}
      <Alert
        onClose={onDismiss}
        severity={notice?.severity ?? 'success'}
        icon={<Icon className={`h-5 w-5 shrink-0 ${color}`} />}
        className="items-center py-2"
        action={canUndo ? (
          <Button size="small" variant="text" className="font-semibold" disabled={busy} onClick={onUndo}>
            Undo
          </Button>
        ) : undefined}
      >
        {notice?.message}
      </Alert>
    </Snackbar>
  );
}

export default UndoSnackbar;
