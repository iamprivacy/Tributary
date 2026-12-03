import { useState } from 'react';
import { decodeHtml } from '../../../utils/formatters';
import { YoutubeSearch, YoutubeSearchSource, useYoutubeSearch } from '../../../hooks/useYoutubeSearch';
import { ChannelSearchResult } from '../types';

export const LAST_CHANNEL_SEARCH_STORAGE_KEY = 'channels.lastSearch';

// The last search's results for this tab, so going back to it shows them again
function readLastSearch(query: string | null | undefined): ChannelSearchResult[] | null {
  if (!query) return null;
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(LAST_CHANNEL_SEARCH_STORAGE_KEY) || 'null');
    return parsed?.query === query && Array.isArray(parsed.results) ? parsed.results : null;
  } catch {
    return null;
  }
}

const CHANNEL_SEARCH: YoutubeSearchSource<ChannelSearchResult> = {
  url: '/api/channels/search',
  decode: (r) => ({ ...r, name: r.name ? decodeHtml(r.name) : r.name }),
  onResults: (query, _count, results) => {
    try {
      window.sessionStorage.setItem(LAST_CHANNEL_SEARCH_STORAGE_KEY, JSON.stringify({ query, results }));
    } catch {
      // sessionStorage unavailable or full; the results are still on screen.
    }
  },
};

export interface ChannelSearch extends YoutubeSearch<ChannelSearchResult> {
  // The query whose results were shown again from the last search, or null
  restoredQuery: string | null;
}

export function useChannelSearch(token: string | null, restoreQuery?: string | null): ChannelSearch {
  const [restored] = useState(() => {
    const results = readLastSearch(restoreQuery);
    return results ? { query: restoreQuery as string, results } : null;
  });
  const searchState = useYoutubeSearch(token, CHANNEL_SEARCH, restored?.results);
  return { ...searchState, restoredQuery: restored?.query ?? null };
}
