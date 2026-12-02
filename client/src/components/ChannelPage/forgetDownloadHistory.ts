import axios from 'axios';
import { serverErrorMessage } from '../../utils/requestError';

export type ForgetResult = { ok: true; released: number } | { ok: false; message: string };

// Frees the download archive lines of these videos, so channel downloads and
// Download all fetch them again. The server skips videos with a file and ignored ones.
export async function forgetDownloadHistory(token: string | null, youtubeIds: string[]): Promise<ForgetResult> {
  try {
    const response = await axios.post<{ released: number }>(
      '/api/videos/forget-download-history',
      { youtubeIds },
      { headers: { 'x-access-token': token ?? '' } }
    );
    return { ok: true, released: response.data.released };
  } catch (err: unknown) {
    return { ok: false, message: serverErrorMessage(err, 'Failed to forget the download history') };
  }
}
