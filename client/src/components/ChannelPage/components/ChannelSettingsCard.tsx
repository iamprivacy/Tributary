import React, { useEffect, useId, useState } from 'react';
import axios from 'axios';
import {
  Button,
  Card,
  CircularProgress,
  MenuItem,
  Select,
  SelectChangeEvent,
  Switch,
  TextField,
} from '../../ui';
import { ChevronDown, Copy as CopyIcon, CheckCircle, XCircle } from '../../../lib/icons';
import { cn } from '../../../lib/cn';
import { useConfig } from '../../../hooks/useConfig';
import { useSubfolders } from '../../../hooks/useSubfolders';
import { useContainerWidth } from '../../../hooks/useContainerWidth';
import { SubfolderAutocomplete } from '../../shared/SubfolderAutocomplete';
import RatingBadge from '../../shared/RatingBadge';
import { SettingRow } from '../../Configuration/common/SettingRow';
import { SettingNote } from '../../Configuration/common/SettingNote';
import { RESOLUTION_OPTIONS, AUDIO_FORMAT_OPTIONS } from '../../../utils/downloadOptions';
import { GLOBAL_DEFAULT_SENTINEL } from '../../../utils/channelHelpers';
import { RATING_OPTIONS } from '../../../utils/ratings';
import { getTabMediaType } from '../../../utils/channelTabs';
import { ChannelSettings, SavedChannelSettings, parseTabList, toM3uSortOrder } from '../channelSettings';
import { useChannelSettings } from '../hooks/useChannelSettings';
import TabsEditor, { TabsEditorRefreshResult } from './TabsEditor';
import UndoSnackbar from './UndoSnackbar';

// The list of groups sits beside the settings from this width; below it the groups are a row of pills.
const SIDE_NAV_MIN_WIDTH = 720;
const OPEN_KEY = 'tributary.channelSettingsOpen';

const REGEX_EXAMPLES = [
  { pattern: '(?i)^(?!.*roblox).*', description: 'Skip titles with "roblox"' },
  { pattern: '(?i)^(?!.*(roblox|minecraft)).*', description: 'Skip titles with "roblox" or "minecraft"' },
  { pattern: '(?i)(Official Trailer|New Trailer)', description: 'Only titles with these phrases' },
];

interface FilterPreview {
  videos: { video_id: string; title: string; matches: boolean }[];
  totalCount: number;
  matchCount: number;
}

interface ChannelSettingsCardProps {
  channelId: string;
  token: string | null;
  platform?: string | null;
  // The channel's auto-download tabs, which the toggles in the header own.
  autoDownloadTabs: string | undefined;
  // The auto-download toggles, kept in view above the groups.
  autoDownloadControls: React.ReactNode;
  onSaved: (saved: SavedChannelSettings) => void;
}

/** A text or number field that saves when you leave it or press Enter; Escape puts it back. */
function CommitField({
  id, value, onCommit, accept, inputType = 'text', placeholder, disabled, list, describedBy, className, fullWidth = false,
}: {
  id: string;
  value: string;
  onCommit: (next: string) => void;
  // Keystrokes that fail this are ignored (a number field takes digits only).
  accept?: RegExp;
  inputType?: 'text' | 'number';
  placeholder?: string;
  disabled?: boolean;
  list?: string;
  describedBy?: string;
  className?: string;
  fullWidth?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onCommit(draft);
  };
  return (
    <TextField
      id={id}
      size="small"
      type={inputType}
      value={draft}
      placeholder={placeholder}
      disabled={disabled}
      className={className}
      fullWidth={fullWidth}
      onChange={(e) => {
        if (!accept || accept.test(e.target.value)) setDraft(e.target.value);
      }}
      onBlur={commit}
      onKeyDown={(e: React.KeyboardEvent) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setDraft(value);
      }}
      inputProps={{ list, autoComplete: 'off', 'aria-describedby': describedBy, min: inputType === 'number' ? 0 : undefined }}
    />
  );
}

function ChoiceSelect({ id, value, options, onChange, disabled }: {
  id: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <Select
      id={id}
      size="small"
      value={value}
      disabled={disabled}
      onChange={(e: SelectChangeEvent<string>) => onChange(e.target.value)}
    >
      {options.map((option) => (
        <MenuItem key={option.value} value={option.value}>{option.label}</MenuItem>
      ))}
    </Select>
  );
}

const minutesOf = (seconds: number | null) => (seconds ? String(Math.floor(seconds / 60)) : '');
const DIGITS = /^\d*$/;

/**
 * Every channel setting, changed in place on the channel page: pick a group,
 * change a setting, and it saves on its own with an Undo.
 */
function ChannelSettingsCard({
  channelId, token, platform, autoDownloadTabs, autoDownloadControls, onSaved,
}: ChannelSettingsCardProps) {
  const uid = useId();
  const fieldId = (name: string) => `${uid}-${name}`;
  const { settings, detectedTabs, loading, loadError, saving, notice, save, undo, applySaved, dismissNotice } =
    useChannelSettings({ channelId, token, onSaved });
  // The auto-download switches save on their own: keep Undo's earlier value in step with them.
  useEffect(() => {
    if (autoDownloadTabs !== undefined) applySaved({ auto_download_enabled_tabs: autoDownloadTabs });
  }, [autoDownloadTabs, applySaved]);
  const { config } = useConfig(token);
  const { subfolders, createSubfolder } = useSubfolders(token);
  const [measureRef, width] = useContainerWidth<HTMLDivElement>();
  const sideNav = width !== null && width >= SIDE_NAV_MIN_WIDTH;
  const [open, setOpen] = useState(() => {
    try { return window.localStorage.getItem(OPEN_KEY) === '1'; } catch { return false; }
  });
  const toggleOpen = () => {
    setOpen((was) => {
      try { window.localStorage.setItem(OPEN_KEY, was ? '0' : '1'); } catch { /* private mode */ }
      return !was;
    });
  };

  const isYouTube = !platform || platform === 'youtube';
  const recordsLive = !platform || ['youtube', 'rumble', 'twitch', 'kick'].includes(platform);
  const hasClips = platform === 'twitch' || platform === 'kick';
  const globalQuality = config.preferredResolution || '1080';

  const [active, setActive] = useState('downloading');

  // Creator names for the Creator field's suggestions; the field works without them.
  const [creatorNames, setCreatorNames] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    axios.get('/api/creators', { headers: { 'x-access-token': token || '' } })
      .then((response) => {
        if (!cancelled && Array.isArray(response.data)) {
          setCreatorNames(response.data.map((creator: { name: string }) => creator.name));
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [open, token]);

  const [preview, setPreview] = useState<FilterPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [showExamples, setShowExamples] = useState(false);
  useEffect(() => setPreview(null), [settings.title_filter_regex]);

  const runPreview = async () => {
    setPreviewing(true);
    setPreviewError(null);
    try {
      const response = await axios.get(`/api/channels/${channelId}/filter-preview`, {
        params: { title_filter_regex: settings.title_filter_regex || '' },
        headers: { 'x-access-token': token || '' },
      });
      setPreview(response.data);
    } catch (err) {
      const serverError = axios.isAxiosError(err) ? (err.response?.data as { error?: string } | undefined)?.error : undefined;
      setPreviewError(serverError || "Couldn't load the preview");
      setPreview(null);
    } finally {
      setPreviewing(false);
    }
  };

  const set = <K extends keyof ChannelSettings>(key: K, value: ChannelSettings[K], message: string) =>
    void save({ [key]: value } as Partial<ChannelSettings>, message);
  const onOff = (on: boolean) => (on ? 'on' : 'off');

  const handleHiddenTabsChange = (nextHidden: string[]) => {
    // A hidden tab stops auto-downloading too, as the server expects.
    const hiddenMediaTypes = new Set(nextHidden.map(getTabMediaType).filter(Boolean));
    const auto = parseTabList(autoDownloadTabs).filter((mediaType) => !hiddenMediaTypes.has(mediaType));
    void save({ hidden_tabs: nextHidden, auto_download_enabled_tabs: auto.join(',') }, 'Tabs on this page saved');
  };
  const handleTabsRefresh = (result: TabsEditorRefreshResult) => {
    const patch = {
      hidden_tabs: result.hiddenTabs,
      auto_download_enabled_tabs: result.autoDownloadEnabledTabs ?? autoDownloadTabs ?? null,
    };
    applySaved(patch, result.detectedTabs);
    onSaved({ ...settings, ...patch, detectedTabs: result.detectedTabs, availableTabs: result.availableTabs });
  };

  const ratingLabel = settings.default_rating
    ? RATING_OPTIONS.find((option) => option.value === settings.default_rating)?.shortLabel || settings.default_rating
    : null;
  const qualityLabel = settings.video_quality ? `${settings.video_quality}p` : `${globalQuality}p`;
  const hasFilters = Boolean(settings.min_duration || settings.max_duration || settings.title_filter_regex);
  const summary = [
    qualityLabel,
    settings.sub_folder && settings.sub_folder !== GLOBAL_DEFAULT_SENTINEL ? `saved to ${settings.sub_folder}` : 'saved to the default folder',
    hasFilters ? 'filtered' : 'no filters',
    ratingLabel ? `rated ${ratingLabel}` : 'no rating override',
    settings.auto_removal_protected ? 'protected from auto-removal' : 'can be auto-removed',
  ].join(', ');

  const audioLabel = AUDIO_FORMAT_OPTIONS.find((option) => option.value === settings.audio_format)?.label || 'video only';
  const hiddenCount = settings.hidden_tabs.length;
  const groups = [
    { id: 'downloading', title: 'Downloading', sum: [qualityLabel, audioLabel.toLowerCase(), recordsLive && `live ${onOff(settings.record_live)}`] },
    { id: 'files', title: 'Files and Plex', sum: [(settings.sub_folder && settings.sub_folder !== GLOBAL_DEFAULT_SENTINEL ? settings.sub_folder : 'default folder'), settings.m3u_enabled && 'playlist file', settings.creator && `creator ${settings.creator}`] },
    { id: 'filters', title: 'Filters', sum: [hasFilters ? [
      (settings.min_duration || settings.max_duration) && 'length',
      settings.title_filter_regex && 'title filter',
    ].filter(Boolean).join(' and ') : 'none'] },
    { id: 'keep', title: 'Ratings, tags and removal', sum: [ratingLabel || 'no rating override', settings.additional_tags && 'tags', settings.auto_removal_protected ? 'protected' : settings.auto_removal_keep_recent_count ? `keeps ${settings.auto_removal_keep_recent_count}` : null] },
    ...(isYouTube ? [{ id: 'tabs', title: 'Tabs', sum: [hiddenCount ? `${hiddenCount} hidden` : 'all shown'] }] : []),
  ];

  const sections: Record<string, React.ReactNode> = {
    downloading: (
      <>
        <SettingRow controlId={fieldId('quality')} label="Quality" controlSize="select" stackControlOnPhone
          description={`For this channel only. The global setting is ${globalQuality}p.`}
          control={(
            <ChoiceSelect id={fieldId('quality')} value={settings.video_quality ?? ''}
              options={[{ value: '', label: `Global setting (${globalQuality}p)` }, ...RESOLUTION_OPTIONS]}
              onChange={(value) => set('video_quality', value || null, 'Quality saved')} />
          )}>
          {isYouTube && (settings.video_quality === '1440' || settings.video_quality === '2160') && (
            <SettingNote tone="warning">
              YouTube serves H.264 only up to 1080p, so this comes as VP9 or AV1 (remuxed into MP4). Older Plex clients may transcode.
            </SettingNote>
          )}
        </SettingRow>
        <SettingRow controlId={fieldId('audio')} label="Audio" controlSize="select" stackControlOnPhone
          description="MP3 files are saved at 192 kbps next to the videos."
          control={(
            <ChoiceSelect id={fieldId('audio')} value={settings.audio_format ?? ''}
              options={[{ value: '', label: 'Video only' }, ...AUDIO_FORMAT_OPTIONS]}
              onChange={(value) => set('audio_format', value || null, 'Audio saved')} />
          )} />
        {isYouTube && (
          <SettingRow controlId={fieldId('members')} label="Members-only videos"
            description="Only if you are a member. These need your cookies, so they are fetched with them; off skips them."
            control={(
              <Switch id={fieldId('members')} checked={settings.download_members_only}
                onChange={(e) => set('download_members_only', e.target.checked, `Members-only videos ${onOff(e.target.checked)}`)} />
            )} />
        )}
        {hasClips && (
          <SettingRow controlId={fieldId('clips')} label="Include clips"
            description="Lists the channel's most viewed clips of the week on a Clips tab, to download like videos."
            control={(
              <Switch id={fieldId('clips')} checked={settings.include_clips}
                onChange={(e) => set('include_clips', e.target.checked, `Clips ${onOff(e.target.checked)}`)} />
            )} />
        )}
        {recordsLive && (
          <SettingRow controlId={fieldId('live')} label="Record live streams"
            description="Records streams while they are live and saves each one as an episode."
            control={(
              <Switch id={fieldId('live')} checked={settings.record_live}
                onChange={(e) => set('record_live', e.target.checked, `Live recording ${onOff(e.target.checked)}`)} />
            )} />
        )}
        {recordsLive && settings.record_live && (
          <SettingRow controlId={fieldId('vod')} label="When the broadcast is posted" controlSize="select" stackControlOnPhone
            control={(
              <ChoiceSelect id={fieldId('vod')} value={settings.live_vod}
                options={[{ value: 'skip', label: 'Skip it, the recording is the episode' }, { value: 'keep', label: 'Download it as well' }]}
                onChange={(value) => set('live_vod', value === 'keep' ? 'keep' : 'skip', 'Broadcast choice saved')} />
            )} />
        )}
      </>
    ),
    files: (
      <>
        <SettingRow controlId={fieldId('folder')} label="Folder"
          description="Where this channel is saved, inside your download folder. Changing it moves the files already there.">
          <SubfolderAutocomplete mode="channel" value={settings.sub_folder}
            onChange={(value) => set('sub_folder', value, 'Folder saved, moving the files')}
            subfolders={subfolders} defaultSubfolderDisplay={config.defaultSubfolder || null}
            label="Folder" createSubfolder={createSubfolder} disabled={saving} />
        </SettingRow>
        <SettingRow controlId={fieldId('layout')} label="File layout" controlSize="select" stackControlOnPhone
          description={`Only affects new downloads. The global setting is ${config.defaultSkipVideoFolder ? 'flat' : 'a folder per video'}.`}
          control={(
            <ChoiceSelect id={fieldId('layout')}
              value={settings.skip_video_folder === null ? 'default' : settings.skip_video_folder ? 'flat' : 'subfolders'}
              options={[
                { value: 'default', label: 'Global setting' },
                { value: 'flat', label: 'Flat, no video folders' },
                { value: 'subfolders', label: 'A folder per video' },
              ]}
              onChange={(value) => set('skip_video_folder', value === 'default' ? null : value === 'flat', 'File layout saved')} />
          )} />
        {config.fileNamingMode === 'plexShow' && (
          <SettingRow controlId={fieldId('seasons')} label="Seasons in Plex" controlSize="select" stackControlOnPhone
            description="Without seasons, Plex lists every video in one list, newest first."
            control={(
              <ChoiceSelect id={fieldId('seasons')} value={settings.plex_seasons}
                options={[{ value: 'show', label: 'A season for each year' }, { value: 'hide', label: 'No seasons, newest first' }]}
                onChange={(value) => set('plex_seasons', value === 'hide' ? 'hide' : 'show', 'Seasons in Plex saved')} />
            )} />
        )}
        <SettingRow controlId={fieldId('m3u')} label="Playlist file (.m3u)"
          description="A playlist of the channel's downloads at the top of its folder. Jellyfin and Emby pick it up."
          control={(
            <Switch id={fieldId('m3u')} checked={settings.m3u_enabled}
              onChange={(e) => set('m3u_enabled', e.target.checked, `Playlist file ${onOff(e.target.checked)}`)} />
          )} />
        {settings.m3u_enabled && (
          <SettingRow controlId={fieldId('m3u-order')} label="Playlist order" controlSize="select" stackControlOnPhone
            control={(
              <ChoiceSelect id={fieldId('m3u-order')} value={settings.m3u_sort_order}
                options={[{ value: 'oldest_first', label: 'Oldest first' }, { value: 'newest_first', label: 'Newest first' }]}
                onChange={(value) => set('m3u_sort_order', toM3uSortOrder(value), 'Playlist order saved')} />
            )} />
        )}
        <SettingRow controlId={fieldId('creator')} label="Creator"
          description="The person behind this channel. Give their channels on other platforms the same creator to see them together.">
          <CommitField id={fieldId('creator')} value={settings.creator} placeholder="None" list={fieldId('creators')}
            fullWidth onCommit={(next) => set('creator', next, 'Creator saved')} />
          <datalist id={fieldId('creators')}>
            {creatorNames.map((name) => <option key={name} value={name} />)}
          </datalist>
        </SettingRow>
      </>
    ),
    filters: (
      <>
        <SettingRow controlId={fieldId('min')} label="Length"
          description="Skip videos shorter or longer than this, in minutes. Leave empty for no limit.">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <CommitField id={fieldId('min')} inputType="number" accept={DIGITS} placeholder="Min" className="w-28"
              value={minutesOf(settings.min_duration)}
              onCommit={(next) => set('min_duration', next ? parseInt(next, 10) * 60 : null, 'Shortest length saved')} />
            to
            <CommitField id={fieldId('max')} inputType="number" accept={DIGITS} placeholder="Max" className="w-28"
              value={minutesOf(settings.max_duration)}
              onCommit={(next) => set('max_duration', next ? parseInt(next, 10) * 60 : null, 'Longest length saved')} />
            min
          </div>
        </SettingRow>
        <SettingRow controlId={fieldId('regex')} label="Title filter"
          description="Only titles matching this Python regex download on their own. Videos you pick by hand always download.">
          <div className="flex flex-wrap items-center gap-2">
            <div className="min-w-0 flex-1 basis-60">
              <CommitField id={fieldId('regex')} value={settings.title_filter_regex ?? ''} placeholder="(?i)podcast|interview"
                fullWidth onCommit={(next) => set('title_filter_regex', next.trim() || null, 'Title filter saved')} />
            </div>
            <Button variant="outlined" size="small" onClick={() => void runPreview()}
              disabled={previewing || !settings.title_filter_regex}>
              {previewing && <CircularProgress size={14} style={{ marginRight: 6 }} />}
              Preview
            </Button>
          </div>
          {preview && (
            <div className="mt-2">
              <p className="text-[13px] text-muted-foreground">
                {preview.matchCount} of the {preview.totalCount} newest videos match
              </p>
              <ul className="mt-1.5 max-h-48 overflow-auto rounded-md border border-border text-xs">
                {preview.videos.map((video) => (
                  <li key={video.video_id} className={cn('flex items-center gap-2 px-2.5 py-1.5', !video.matches && 'opacity-50 line-through')}>
                    {video.matches
                      ? <CheckCircle size={14} className="shrink-0 text-success" aria-label="Matches" />
                      : <XCircle size={14} className="shrink-0 text-destructive" aria-label="No match" />}
                    {video.title}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {previewError && <p className="mt-2 text-[13px] text-destructive">{previewError}</p>}
          <Button variant="text" size="small" className="mt-1 px-0" onClick={() => setShowExamples((was) => !was)}>
            {showExamples ? 'Hide examples' : 'Show examples'}
          </Button>
          {showExamples && (
            <ul className="mt-1 flex flex-col gap-1.5">
              {REGEX_EXAMPLES.map((example) => (
                <li key={example.pattern} className="flex items-center gap-2 rounded-md bg-muted px-2.5 py-1.5 text-xs">
                  <code className="break-all">{example.pattern}</code>
                  <span className="ml-auto text-right text-muted-foreground">{example.description}</span>
                  <button type="button" aria-label={`Copy ${example.pattern}`} className="p-1 text-muted-foreground hover:text-foreground"
                    onClick={() => { void navigator.clipboard?.writeText(example.pattern).catch(() => {}); }}>
                    <CopyIcon size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SettingRow>
      </>
    ),
    keep: (
      <>
        <SettingRow controlId={fieldId('rating')} label="Rating" controlSize="select" stackControlOnPhone
          description={(
            <>Used when a video has no rating of its own. Now: <RatingBadge rating={ratingLabel || 'Global'} size="small" /></>
          )}
          control={(
            <ChoiceSelect id={fieldId('rating')} value={settings.default_rating ?? ''}
              options={[{ value: '', label: 'No override' }, ...RATING_OPTIONS.filter((option) => option.value !== '')]}
              onChange={(value) => set('default_rating', value || null, 'Rating saved')} />
          )} />
        <SettingRow controlId={fieldId('tags')} label="Tags"
          description="Added to every video from this channel, handy in Jellyfin. Separate them with |.">
          <CommitField id={fieldId('tags')} value={settings.additional_tags ?? ''} placeholder="news|documentary" fullWidth
            onCommit={(next) => set('additional_tags', next.trim() || null, 'Tags saved')} />
        </SettingRow>
        <SettingRow controlId={fieldId('protect')} label="Protect from auto-removal"
          description="Automatic cleanup never deletes this channel's videos. Deleting by hand still works."
          control={(
            <Switch id={fieldId('protect')} checked={settings.auto_removal_protected}
              onChange={(e) => {
                const on = e.target.checked;
                // Protection covers every video, so a keep-newest count would mean nothing.
                void save(
                  on ? { auto_removal_protected: true, auto_removal_keep_recent_count: null } : { auto_removal_protected: false },
                  `Protection from auto-removal ${onOff(on)}`,
                );
              }} />
          )} />
        <SettingRow controlId={fieldId('keep')} label="Always keep newest" disabled={settings.auto_removal_protected}
          description={settings.auto_removal_protected
            ? 'Not needed while the whole channel is protected.'
            : 'Cleanup always leaves this many of the newest downloads. Leave empty for no limit.'}
          control={(
            <CommitField id={fieldId('keep')} inputType="number" accept={/^([1-9]\d*)?$/} placeholder="No limit" className="w-28"
              disabled={settings.auto_removal_protected}
              value={settings.auto_removal_keep_recent_count ? String(settings.auto_removal_keep_recent_count) : ''}
              onCommit={(next) => set('auto_removal_keep_recent_count', next ? parseInt(next, 10) : null, 'Keep newest saved')} />
          )} />
      </>
    ),
    tabs: isYouTube ? (
      <div className="px-5 py-4">
        <TabsEditor channelId={channelId} token={token} detectedTabs={detectedTabs} hiddenTabs={settings.hidden_tabs}
          onHiddenTabsChange={handleHiddenTabsChange} onRefresh={handleTabsRefresh} disabled={saving} />
      </div>
    ) : null,
  };

  const activeId = groups.some((group) => group.id === active) ? active : 'downloading';

  return (
    <Card elevation={3} className="mb-4" data-testid="channel-settings-card">
      <div ref={measureRef} className={cn(sideNav ? 'px-5 pb-2 pt-4' : 'px-3 pb-1.5 pt-3')}>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pb-3">
          <h2 className="font-display text-base font-semibold">Channel settings</h2>
          <div className="order-3 flex min-w-0 basis-full flex-wrap items-center gap-2 sm:order-none sm:basis-auto">
            <span className="text-sm text-muted-foreground">Download new uploads automatically</span>
            {autoDownloadControls}
          </div>
          <Button variant="outlined" size="small" className="ml-auto" onClick={toggleOpen}
            aria-expanded={open} aria-controls={fieldId('groups')}
            endIcon={<ChevronDown size={16} className={cn('transition-transform', open && 'rotate-180')} />}>
            All settings
          </Button>
          {!open && !loading && !loadError && (
            <p className="order-4 basis-full text-[13px] text-muted-foreground" data-testid="channel-settings-summary">{summary}</p>
          )}
        </div>

        {open && (
          <div id={fieldId('groups')} className={cn('border-t border-border/60 py-3.5', sideNav && 'grid grid-cols-[220px_minmax(0,1fr)] items-start gap-5')}>
            {loading ? (
              <div className="flex justify-center p-6"><CircularProgress size={24} /></div>
            ) : loadError ? (
              <p className="p-4 text-sm text-destructive">{loadError}</p>
            ) : (
              <>
                <div role="tablist" aria-label="Setting groups" aria-orientation={sideNav ? 'vertical' : 'horizontal'}
                  className={cn(sideNav ? 'flex flex-col gap-0.5' : '-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-3 [scrollbar-width:none]')}>
                  {groups.map((group) => {
                    const selected = group.id === activeId;
                    return (
                      <button key={group.id} type="button" role="tab" data-settings-group id={fieldId(`tab-${group.id}`)}
                        aria-selected={selected} aria-controls={fieldId('panel')}
                        onClick={() => setActive(group.id)}
                        className={cn(
                          'shrink-0 text-left text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary',
                          sideNav ? 'rounded-xl px-3 py-2.5' : 'whitespace-nowrap rounded-full border border-border px-3.5 py-1.5',
                          selected ? 'border-transparent bg-primary/15 text-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                        )}>
                        {group.title}
                        {sideNav && (
                          <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                            {group.sum.filter(Boolean).join(', ')}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
                <div role="tabpanel" id={fieldId('panel')} aria-labelledby={fieldId(`tab-${activeId}`)}
                  className="divide-y divide-border/60 overflow-hidden rounded-ui border border-border bg-card">
                  {sections[activeId]}
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <UndoSnackbar notice={notice} canUndo={Boolean(notice?.undo)} busy={saving}
        onUndo={() => { void undo(); }} onDismiss={dismissNotice} />
    </Card>
  );
}

export default ChannelSettingsCard;
