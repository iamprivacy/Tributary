// Tributary: a list of clips, for the clip editor and the Clips page:
// each one's thumbnail, title, range and state, with play, download and
// delete. Delete asks first: it removes the clip's file.

import React, { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Download as DownloadIcon, Play as PlayIcon, Scissors as ClipIcon, Trash2 as DeleteIcon } from '../../lib/icons';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  IconButton,
  Tooltip,
  Typography,
} from '../ui';
import {
  clipDownloadUrl,
  clipPlayUrl,
  clipThumbnailUrl,
  deleteClip,
  errorText,
  formatClipTime,
  type Clip,
} from './clipsApi';
import { formatBytes } from '../../utils/formatters';

interface ClipListProps {
  token: string | null;
  clips: Clip[];
  // The Clips page names each clip's channel and video; the editor needn't
  showSource?: boolean;
  onDeleted: (id: number) => void;
  emptyText?: string;
}

const STATUS_CHIPS: Record<Clip['status'], { label: string; color: 'default' | 'success' | 'error' | 'warning' | 'info' }> = {
  making: { label: 'Making', color: 'info' },
  ready: { label: 'Ready', color: 'success' },
  failed: { label: 'Failed', color: 'error' },
  missing: { label: 'File missing', color: 'warning' },
};

function ClipThumbnail({ clip, token }: { clip: Clip; token: string | null }) {
  const [broken, setBroken] = useState(false);
  const box = 'w-28 sm:w-36 aspect-video shrink-0 rounded-md overflow-hidden bg-muted flex items-center justify-center';
  if (clip.status === 'making') {
    return (
      <Box className={box}>
        <CircularProgress size={22} />
      </Box>
    );
  }
  if (clip.status !== 'ready' || broken) {
    return (
      <Box className={box}>
        <ClipIcon size={22} className="text-muted-foreground" />
      </Box>
    );
  }
  return (
    <Box className={box}>
      <img
        src={clipThumbnailUrl(clip.id, token)}
        alt=""
        loading="lazy"
        className="w-full h-full object-cover"
        onError={() => setBroken(true)}
      />
    </Box>
  );
}

export default function ClipList({ token, clips, showSource = false, onDeleted, emptyText }: ClipListProps) {
  const [playing, setPlaying] = useState<Clip | null>(null);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const remove = async (clip: Clip) => {
    setDeleting(clip.id);
    setError(null);
    try {
      await deleteClip(token, clip.id);
      setConfirmId(null);
      onDeleted(clip.id);
    } catch (err) {
      setError(errorText(err, 'Could not delete the clip'));
    } finally {
      setDeleting(null);
    }
  };

  if (clips.length === 0) {
    return emptyText ? (
      <Typography variant="body2" color="text.secondary">
        {emptyText}
      </Typography>
    ) : null;
  }

  return (
    <Box data-testid="clip-list">
      {error && (
        <Alert severity="error" className="mb-2" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {clips.map((clip) => {
        const status = STATUS_CHIPS[clip.status];
        const made = clip.createdAt ? new Date(clip.createdAt) : null;
        const length = clip.duration ?? clip.endSeconds - clip.startSeconds;
        return (
          <Box key={clip.id} className="py-3 border-b border-border last:border-b-0" data-testid="clip-row">
            <Box className="flex gap-3 min-w-0">
              <ClipThumbnail clip={clip} token={token} />
              <Box className="flex-1 min-w-0">
                <Typography variant="body2" fontWeight={600} className="break-words">
                  {clip.title}
                </Typography>
                {showSource && (
                  <Typography variant="caption" color="text.secondary" component="div" noWrap>
                    <RouterLink to={`/channel/${clip.channelId}`} className="text-primary hover:underline">
                      {clip.channelName ?? 'Channel'}
                    </RouterLink>
                    {clip.videoTitle ? ` • ${clip.videoTitle}` : ''}
                  </Typography>
                )}
                <Typography variant="caption" color="text.secondary" component="div">
                  {[
                    `${formatClipTime(clip.startSeconds)} to ${formatClipTime(clip.endSeconds)}`,
                    `${formatClipTime(length)} long`,
                    clip.exact ? 'exact cut' : '',
                    clip.fileSize ? formatBytes(clip.fileSize) : '',
                    made ? made.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '',
                  ]
                    .filter(Boolean)
                    .join(' • ')}
                </Typography>
                <Box className="flex items-center gap-1 mt-1 flex-wrap">
                  <Chip size="small" variant="outlined" color={status.color} label={status.label} />
                  <Box className="flex-1" />
                  {clip.status === 'ready' && (
                    <>
                      <Tooltip title="Play">
                        <IconButton size="small" aria-label={`Play ${clip.title}`} onClick={() => setPlaying(clip)}>
                          <PlayIcon size={16} />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title="Download">
                        <IconButton size="small" aria-label={`Download ${clip.title}`} asChild>
                          <a href={clipDownloadUrl(clip.id, token)} download>
                            <DownloadIcon size={16} />
                          </a>
                        </IconButton>
                      </Tooltip>
                    </>
                  )}
                  {showSource && clip.videoId !== null && (
                    <Tooltip title="Open the video in the clip editor">
                      <IconButton size="small" aria-label={`Clip more of ${clip.videoTitle ?? 'this video'}`} asChild>
                        <RouterLink to={`/clip/${clip.videoId}`}>
                          <ClipIcon size={16} />
                        </RouterLink>
                      </IconButton>
                    </Tooltip>
                  )}
                  {confirmId !== clip.id && (
                    <Tooltip title="Delete the clip and its file">
                      <IconButton
                        size="small"
                        aria-label={`Delete ${clip.title}`}
                        onClick={() => setConfirmId(clip.id)}
                        disabled={deleting === clip.id}
                      >
                        <DeleteIcon size={16} />
                      </IconButton>
                    </Tooltip>
                  )}
                </Box>
                {clip.status === 'failed' && clip.errorMessage && (
                  <Typography variant="caption" color="error" component="div" className="mt-1 break-words">
                    {clip.errorMessage}
                  </Typography>
                )}
              </Box>
            </Box>
            {confirmId === clip.id && (
              <Alert
                severity="warning"
                className="mt-2"
                action={
                  <Box className="flex gap-2">
                    <Button size="small" variant="contained" color="primary" onClick={() => setConfirmId(null)} autoFocus>
                      Keep
                    </Button>
                    <Button
                      size="small"
                      variant="outlined"
                      color="error"
                      startIcon={<DeleteIcon size={14} />}
                      onClick={() => void remove(clip)}
                      disabled={deleting === clip.id}
                    >
                      Delete
                    </Button>
                  </Box>
                }
              >
                <Typography variant="body2">
                  {clip.status === 'making'
                    ? 'Stop making this clip?'
                    : 'Delete this clip? Its file is deleted from the library too.'}
                </Typography>
              </Alert>
            )}
          </Box>
        );
      })}
      <Dialog open={playing !== null} onClose={() => setPlaying(null)} maxWidth="md" fullWidth>
        <DialogTitle>{playing?.title}</DialogTitle>
        <DialogContent>
          {playing && (
            <video
              key={playing.id}
              data-testid="clip-video"
              src={clipPlayUrl(playing.id, token)}
              controls
              autoPlay
              playsInline
              className="w-full rounded-md bg-black"
              style={{ maxHeight: '70vh' }}
            />
          )}
        </DialogContent>
      </Dialog>
    </Box>
  );
}
