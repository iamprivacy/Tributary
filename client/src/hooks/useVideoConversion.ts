import { useCallback, useState } from 'react';
import axios from 'axios';
import { useSocketEvents } from './useSocketEvents';
import { formatFileSize } from '../utils/formatters';

// Tributary: converting downloaded videos (see components/shared/ConvertVideosDialog).

export interface ConvertResult {
  queued: number[];
  skipped: { id: number; reason: string }[];
}

/** The server's message when one video has been converted, or could not be. */
export interface ConversionFinished {
  videoId: number;
  title: string | null;
  target: string;
  oldSize: number | null;
  newSize: number | null;
  error: string | null;
  // The file was already that size or smaller
  unchanged?: boolean;
  // Converting would have made the file bigger, so the original was kept
  larger?: boolean;
}

const targetName = (target: string) => (target === 'audio' ? 'audio only' : `${target}p`);
const videos = (n: number) => `${n} video${n === 1 ? '' : 's'}`;

export function startedMessage({ queued, skipped }: ConvertResult, target: string): string {
  const start = queued.length > 0 ? `Converting ${videos(queued.length)} to ${targetName(target)}.` : 'Nothing to convert.';
  return skipped.length > 0 ? `${start} ${videos(skipped.length)} skipped.` : start;
}

export function finishedMessage(done: ConversionFinished): string {
  const title = done.title || 'A video';
  if (done.error) return `${title} was not converted: ${done.error}`;
  if (done.larger) return `${title} kept its original file: converting it to ${targetName(done.target)} would have made it bigger.`;
  if (done.unchanged) return `${title} was already ${targetName(done.target)} or smaller; nothing changed.`;
  const sizes = done.oldSize && done.newSize ? ` (${formatFileSize(done.oldSize)} to ${formatFileSize(done.newSize)})` : '';
  return `Converted ${title} to ${targetName(done.target)}${sizes}.`;
}

export function useConvertVideos(token: string | null) {
  const [pending, setPending] = useState(false);
  const convert = useCallback(async (videoIds: number[], target: string, local: boolean): Promise<ConvertResult> => {
    setPending(true);
    try {
      const { data } = await axios.post<ConvertResult>('/api/videos/convert', { videoIds, target, local }, {
        headers: { 'x-access-token': token },
      });
      return data;
    } finally {
      setPending(false);
    }
  }, [token]);
  return { convert, pending };
}

const FINISHED_TYPES = ['videoConversionFinished'];

/** Calls onFinished for every video the server finishes converting while mounted. */
export function useConversionFinished(onFinished: (done: ConversionFinished) => void): void {
  useSocketEvents<ConversionFinished>(FINISHED_TYPES, onFinished, () => {});
}
