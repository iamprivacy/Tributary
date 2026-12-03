import React, { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { useNavigate } from 'react-router-dom';
import { Typography } from '../../ui';
import ResultsGrid from '../../FindChannels/components/ResultsGrid';
import { useChannelSearch } from '../../FindChannels/hooks/useChannelSearch';
import { ChannelSearchResult, PageSize } from '../../FindChannels/types';
import { isExplicitChannelReference, normalizeChannelUrl } from '../../../utils/channelHelpers';
import { platformFor } from '../../../platforms';
import { serverErrorMessage } from '../../../utils/requestError';

// YouTube's results per search; the other sites give up to 10 each as well
const RESULTS_PER_SITE: PageSize = 10;
const GENERIC_SITE_ERRORS = new Set(['Search failed', 'Search timed out']);

interface OnlineChannelResultsProps {
  token: string | null;
  // A name, a link or an @handle; empty hides the section
  query: string;
  onSubscribe: (result: ChannelSearchResult) => void;
  onError: (message: string) => void;
}

interface LinkedChannel {
  result: ChannelSearchResult | null;
  loading: boolean;
  error: string | null;
}

/**
 * The channel a link names. /addchannelinfo reads it on its site and stores
 * it (not subscribed), so its channel page can open.
 */
export async function lookUpChannel(
  token: string | null,
  url: string,
  signal?: AbortSignal
): Promise<ChannelSearchResult> {
  const res = await axios.post('/addchannelinfo', { url }, {
    headers: token ? { 'x-access-token': token } : undefined,
    signal,
  });
  const info = res.data?.channelInfo;
  if (res.data?.status !== 'success' || !info?.id) {
    throw new Error('Channel not found');
  }
  return {
    channelId: info.id,
    name: info.uploader || info.title || url,
    handle: null,
    url: info.url || url,
    thumbnailUrl: `/images/channelthumb-${info.id}.jpg`,
    subscriberCount: null,
    videoCount: null,
    description: null,
    subscribed: Boolean(info.enabled),
    platform: info.platform || 'youtube',
  };
}

// Channels on YouTube and every other site for what the Channels search bar holds
export default function OnlineChannelResults({ token, query, onSubscribe, onError }: OnlineChannelResultsProps) {
  const navigate = useNavigate();
  const nameSearch = useChannelSearch(token, query);
  const { search, cancel } = nameSearch;
  // Back from a channel page: the same query's results are already shown, so not searched again
  const restoredQueryRef = useRef(nameSearch.restoredQuery);
  const [linked, setLinked] = useState<LinkedChannel>({ result: null, loading: false, error: null });
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const explicitUrl = isExplicitChannelReference(query) ? normalizeChannelUrl(query) : null;

  useEffect(() => {
    if (!query) {
      cancel();
      return undefined;
    }
    if (query === restoredQueryRef.current && attempt === 0) return undefined;
    restoredQueryRef.current = null;
    if (!explicitUrl) {
      search(query, RESULTS_PER_SITE);
      return undefined;
    }
    cancel();
    const controller = new AbortController();
    setLinked({ result: null, loading: true, error: null });
    lookUpChannel(token, explicitUrl, controller.signal)
      .then((result) => setLinked({ result, loading: false, error: null }))
      .catch((err) => {
        if (axios.isCancel(err)) return;
        setLinked({ result: null, loading: false, error: serverErrorMessage(err, 'Channel not found') });
      });
    return () => controller.abort();
  }, [query, explicitUrl, token, search, cancel, attempt]);

  // Not yet stored: store it (not subscribed) first, then open its page
  const openResult = useCallback(async (result: ChannelSearchResult) => {
    if (result.subscribed || explicitUrl) {
      navigate(`/channel/${result.channelId}`);
      return;
    }
    setOpeningId(result.channelId);
    try {
      const stored = await lookUpChannel(token, result.url);
      navigate(`/channel/${stored.channelId}`);
    } catch (err) {
      onError(serverErrorMessage(err, `Could not open ${result.name}. Please try again.`));
    } finally {
      setOpeningId(null);
    }
  }, [explicitUrl, navigate, token, onError]);

  if (!query) return null;

  const siteErrors = explicitUrl ? {} : nameSearch.errors;
  const failedSites = Object.keys(siteErrors).map((key) => platformFor(key).label);
  // YouTube's bot check explains itself; other failures only name the site
  const youtubeNote = siteErrors.youtube && !GENERIC_SITE_ERRORS.has(siteErrors.youtube) ? siteErrors.youtube : null;

  return (
    <section aria-label="Found online" className="mt-6 flex flex-col gap-3">
      <Typography variant="subtitle1" style={{ fontWeight: 600 }}>
        Found online
      </Typography>
      {failedSites.length > 0 && (
        <Typography variant="body2" color="text.secondary">
          {`Could not search ${failedSites.join(', ')} just now.`}
          {youtubeNote && ` ${youtubeNote}`}
        </Typography>
      )}
      <ResultsGrid
        results={explicitUrl ? (linked.result ? [linked.result] : []) : nameSearch.results}
        loading={explicitUrl ? linked.loading : nameSearch.loading}
        error={explicitUrl ? linked.error : nameSearch.error}
        lastQuery={query}
        pageSize={RESULTS_PER_SITE}
        onResultClick={openResult}
        onSubscribe={onSubscribe}
        openingChannelId={openingId}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    </section>
  );
}
