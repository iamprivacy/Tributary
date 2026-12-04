import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ChannelSettings, EMPTY_SETTINGS, SavedChannelSettings, normalizeSettings } from '../channelSettings';

export interface ChannelSettingsNotice {
  message: string;
  severity: 'success' | 'warning' | 'error';
  // Present only on success: the values Undo puts back.
  undo?: Partial<ChannelSettings>;
}

interface UseChannelSettingsParams {
  channelId: string | undefined;
  token: string | null;
  // Every save that lands, so the page can update its copy of the channel.
  onSaved: (saved: SavedChannelSettings) => void;
}

type Patch = Partial<ChannelSettings>;

const SUBFOLDER_BUSY =
  "The folder can't change while this channel is downloading. Try again when its downloads finish.";

function errorMessage(err: unknown): string {
  if (axios.isAxiosError(err)) {
    if (err.response?.status === 409) return SUBFOLDER_BUSY;
    const serverError = (err.response?.data as { error?: unknown } | undefined)?.error;
    if (typeof serverError === 'string' && serverError) return `Not saved: ${serverError}`;
  }
  return 'Not saved: the server could not be reached';
}

const pick = (source: ChannelSettings, keys: Array<keyof ChannelSettings>): Patch =>
  Object.fromEntries(keys.map((key) => [key, source[key]])) as Patch;

/**
 * Loads a channel's settings and saves each change on its own, one request at a
 * time, with an Undo for the last one. A failed save puts the old values back.
 */
export function useChannelSettings({ channelId, token, onSaved }: UseChannelSettingsParams) {
  const [settings, setSettings] = useState<ChannelSettings>(EMPTY_SETTINGS);
  const [detectedTabs, setDetectedTabs] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<ChannelSettingsNotice | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // The page is reused across channels: a reply for the last one is dropped.
  const channelIdRef = useRef(channelId);
  channelIdRef.current = channelId;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  // Saves queue up rather than overlap, so they land in the order they were made.
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingRef = useRef(0);

  useEffect(() => {
    if (!channelId) return undefined;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setNotice(null);
    axios
      .get(`/api/channels/${channelId}/settings`, { headers: { 'x-access-token': token || '' } })
      .then((response) => {
        if (cancelled) return;
        setSettings(normalizeSettings(response.data));
        setDetectedTabs(Array.isArray(response.data?.detected_tabs) ? response.data.detected_tabs : []);
      })
      .catch(() => {
        if (!cancelled) setLoadError("Couldn't load this channel's settings");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [channelId, token]);

  const run = useCallback((patch: Patch, message: string | null, withUndo: boolean) => {
    if (!channelId) return Promise.resolve();
    const requestChannelId = channelId;
    const keys = Object.keys(patch) as Array<keyof ChannelSettings>;
    const previous = pick(settingsRef.current, keys);
    setSettings((current) => ({ ...current, ...patch }));
    setNotice(null);
    pendingRef.current += 1;
    setSaving(true);

    const body: Record<string, unknown> = { ...patch };
    if (typeof patch.creator === 'string') body.creator = patch.creator.trim() || null;

    const work = async () => {
      try {
        const response = await axios.put(`/api/channels/${requestChannelId}/settings`, body, {
          headers: { 'x-access-token': token || '' },
        });
        if (channelIdRef.current !== requestChannelId) return;
        const raw = response.data?.settings ?? {};
        const saved = normalizeSettings(raw);
        // Only the keys this save sent: a later change still on its way keeps its value.
        setSettings((current) => ({ ...current, ...pick(saved, keys) }));
        const detected: string[] = Array.isArray(raw.detected_tabs) ? raw.detected_tabs : [];
        if (Array.isArray(raw.detected_tabs)) setDetectedTabs(detected);
        onSavedRef.current({
          ...saved,
          detectedTabs: detected,
          availableTabs: Array.isArray(raw.available_tabs)
            ? raw.available_tabs
            : detected.filter((tab) => !saved.hidden_tabs.includes(tab)),
          creator_id: raw.creator_id ?? null,
        });
        if (message) setNotice({ message, severity: 'success', undo: withUndo ? previous : undefined });
      } catch (err) {
        if (channelIdRef.current !== requestChannelId) return;
        setSettings((current) => ({ ...current, ...previous }));
        setNotice({ message: errorMessage(err), severity: 'error' });
      } finally {
        pendingRef.current -= 1;
        if (pendingRef.current === 0) setSaving(false);
      }
    };
    queueRef.current = queueRef.current.then(work);
    return queueRef.current;
  }, [channelId, token]);

  /** Saves the changed values; the notice says `message` and offers Undo. */
  const save = useCallback((patch: Patch, message: string) => run(patch, message, true), [run]);

  const undo = useCallback(() => {
    const values = notice?.undo;
    if (!values) return Promise.resolve();
    return run(values, 'Change undone', false);
  }, [notice, run]);

  /** A tab re-check already saved on the server: take its result as is. */
  const applySaved = useCallback((patch: Patch, nextDetectedTabs?: string[]) => {
    setSettings((current) => ({ ...current, ...patch }));
    if (nextDetectedTabs) setDetectedTabs(nextDetectedTabs);
  }, []);

  const dismissNotice = useCallback(() => setNotice(null), []);

  return { settings, detectedTabs, loading, loadError, saving, notice, save, undo, applySaved, dismissNotice };
}

export default useChannelSettings;
