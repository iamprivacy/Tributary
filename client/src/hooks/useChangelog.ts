import { useState, useEffect, useCallback } from 'react';

// Tributary: the server's own CHANGELOG.md (the CSP does not let the page fetch other sites)
const CHANGELOG_URL = '/api/changelog';
const CACHE_DURATION_MS = 5 * 60 * 1000; // 5 minutes cache

interface UseChangelogResult {
  content: string | null;
  loading: boolean;
  error: string | null;
  refetch: () => Promise<void>;
}

// Simple in-memory cache
let cache: { content: string; timestamp: number } | null = null;

export const useChangelog = (): UseChangelogResult => {
  const [content, setContent] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchChangelog = useCallback(async (bypassCache = false) => {
    // Check cache first (unless bypassing)
    if (!bypassCache && cache && Date.now() - cache.timestamp < CACHE_DURATION_MS) {
      setContent(cache.content);
      setLoading(false);
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const response = await fetch(CHANGELOG_URL, {
        headers: { 'x-access-token': localStorage.getItem('authToken') || '' },
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch changelog: ${response.statusText}`);
      }

      const text = await response.text();

      // Update cache
      cache = { content: text, timestamp: Date.now() };

      setContent(text);
    } catch (err) {
      console.error('Failed to fetch changelog:', err);
      setError(err instanceof Error ? err.message : 'Failed to load changelog');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchChangelog();
  }, [fetchChangelog]);

  // refetch always bypasses cache for manual refresh
  const refetch = useCallback(() => fetchChangelog(true), [fetchChangelog]);

  return {
    content,
    loading,
    error,
    refetch,
  };
};
