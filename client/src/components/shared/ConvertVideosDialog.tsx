import React, { useEffect, useId, useMemo, useState } from 'react';
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '../ui';
import { Checkbox, FormControlLabel, RadioGroup, RadioGroupItem } from '../ui/form';
import { RESOLUTION_OPTIONS } from '../../utils/downloadOptions';

// Tributary: makes downloaded videos smaller, a lower resolution or audio only.
// The server tries the platform for the smaller version first and re-encodes the
// file itself when it cannot (or when asked to); the result replaces the original.

export const AUDIO_TARGET = 'audio';

/** What the dialog needs to know about each selected video. */
export interface ConvertCandidate {
  id: number;
  // The file's height in pixels, when known
  height: number | null;
  hasVideoFile: boolean;
  removed: boolean;
  // Downloading, converting or recording right now
  busy: boolean;
  isMp4: boolean;
}

type SkipReason = 'removed' | 'no-video-file' | 'busy' | 'too-small' | 'not-mp4';

const SKIP_TEXT: Record<SkipReason, (n: number, target: string) => string> = {
  removed: (n) => `${n} ${n === 1 ? 'is' : 'are'} deleted or missing`,
  'no-video-file': (n) => `${n} ${n === 1 ? 'has' : 'have'} no video file`,
  busy: (n) => `${n} ${n === 1 ? 'is' : 'are'} downloading or converting`,
  'too-small': (n, target) => `${n} ${n === 1 ? 'is' : 'are'} already ${target}p or smaller`,
  'not-mp4': (n) => `${n} ${n === 1 ? 'is not an MP4' : 'are not MP4s'}, which only downloading again can convert`,
};

/** Mirrors the server's checks (conversionModule.skipReason), so the counts match. */
export function skipReason(video: ConvertCandidate, target: string, local: boolean): SkipReason | null {
  if (video.removed) return 'removed';
  if (!video.hasVideoFile) return 'no-video-file';
  if (video.busy) return 'busy';
  if (target === AUDIO_TARGET) return null;
  if (video.height && video.height <= Number(target)) return 'too-small';
  if (local && !video.isMp4) return 'not-mp4';
  return null;
}

/** The resolutions worth offering: below the tallest convertible video (all of them when no height is known). */
export function offeredResolutions(videos: ConvertCandidate[]) {
  const heights = videos.filter((video) => skipReason(video, AUDIO_TARGET, false) === null).map((video) => video.height);
  const tallest = heights.length > 0 && heights.every((height) => height) ? Math.max(...(heights as number[])) : null;
  return RESOLUTION_OPTIONS.filter((option) => tallest === null || Number(option.value) < tallest).reverse();
}

/** The default when offered, else the closest offered size below it, else the smallest offered, else audio. */
function firstChoice(offered: { value: string }[], defaultResolution: string) {
  if (offered.some((option) => option.value === defaultResolution)) return defaultResolution;
  const below = offered.find((option) => Number(option.value) < Number(defaultResolution));
  return below?.value ?? offered[offered.length - 1]?.value ?? AUDIO_TARGET;
}

interface ConvertVideosDialogProps {
  open: boolean;
  onClose: () => void;
  videos: ConvertCandidate[];
  // Settings > Core: Default size when converting a video
  defaultResolution: string;
  onConvert: (target: string, local: boolean) => void | Promise<void>;
  pending?: boolean;
}

export default function ConvertVideosDialog({ open, onClose, videos, defaultResolution, onConvert, pending = false }: ConvertVideosDialogProps) {
  const id = useId();
  const offered = useMemo(() => offeredResolutions(videos), [videos]);
  const [target, setTarget] = useState(AUDIO_TARGET);
  const [local, setLocal] = useState(false);

  useEffect(() => {
    if (open) {
      setTarget(firstChoice(offered, defaultResolution));
      setLocal(false);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const audio = target === AUDIO_TARGET;
  const here = local && !audio;
  const skipped = new Map<SkipReason, number>();
  let count = 0;
  for (const video of videos) {
    const reason = skipReason(video, target, here);
    if (reason) skipped.set(reason, (skipped.get(reason) || 0) + 1);
    else count += 1;
  }
  const skippedText = [...skipped].map(([reason, n]) => SKIP_TEXT[reason](n, target)).join(', ');
  const noun = (n: number) => (n === 1 ? 'video' : 'videos');

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Convert {videos.length} {noun(videos.length)}</DialogTitle>
      <DialogContent>
        <div className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-sm font-semibold mb-2">Make smaller</legend>
            <RadioGroup value={target} onValueChange={setTarget} aria-label="Convert to">
              {offered.map((option) => (
                <div key={option.value} className="flex items-center gap-2">
                  <RadioGroupItem id={`${id}-${option.value}`} value={option.value} />
                  <label htmlFor={`${id}-${option.value}`} className="text-sm cursor-pointer">
                    {option.label}{option.value === defaultResolution ? ' (default)' : ''}
                  </label>
                </div>
              ))}
              <div className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-audio`} value={AUDIO_TARGET} />
                <label htmlFor={`${id}-audio`} className="text-sm cursor-pointer">
                  Audio only (MP3), removes the video file
                </label>
              </div>
            </RadioGroup>
          </fieldset>

          {!audio && (
            <div>
              <FormControlLabel
                control={<Checkbox checked={local} onChange={(event) => setLocal(event.target.checked)} />}
                label="Convert here instead of downloading again"
              />
              <Typography variant="caption" color="text.secondary" component="p">
                {local
                  ? 'Re-encodes the file on this server, one video at a time. It takes about as long as the video, or longer, and carries on after a restart.'
                  : 'Downloads the smaller version first. A video the site has no smaller version of, or that can no longer be downloaded, is converted on this server instead.'}
              </Typography>
            </div>
          )}

          <Typography variant="body2" color="text.secondary">
            The converted file replaces the original.
          </Typography>
          {skippedText && (
            <Alert severity="info">{`Skipped: ${skippedText}.`}</Alert>
          )}
        </div>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} variant="outlined">Cancel</Button>
        <Button onClick={() => { void onConvert(target, here); }} variant="contained" color="primary" disabled={count === 0 || pending}>
          Convert {count} {noun(count)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
