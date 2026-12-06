import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Chip, MenuItem, Select, SelectChangeEvent, Switch, TextField } from '../../ui';
import { Info } from '../../../lib/icons';
import { useMediaQuery } from '../../../hooks/useMediaQuery';
import { cn } from '../../../lib/cn';
import SubtitleLanguageSelector from '../SubtitleLanguageSelector';
import { SettingsSection } from '../common/SettingsSection';
import { SettingRow, settingDescriptionId } from '../common/SettingRow';
import { SettingNote } from '../common/SettingNote';
import { CoreFoldersSection } from './components/CoreFoldersSection';
import { FlatStructureDialog } from './components/AffectedChannelsDialog';
import { ScheduleSummary } from './components/ScheduleSummary';
import { VideoFilenameTemplate } from './components/VideoFilenameTemplate';
import { getChannelFilesOptions } from '../helpers';
import { ConfigState, DeploymentEnvironment, PlatformManagedState } from '../types';

interface CoreSettingsSectionProps {
  config: ConfigState;
  deploymentEnvironment: DeploymentEnvironment;
  isPlatformManaged: PlatformManagedState;
  onConfigChange: (updates: Partial<ConfigState>) => void;
  token: string | null;
  filenameTemplateSaveRequirement?: string | null;
  onFilenameTemplatePreviewSuccess?: (prefix: string) => void;
}

type BooleanConfigKey = { [K in keyof ConfigState]: ConfigState[K] extends boolean ? K : never }[keyof ConfigState];

const PHONE_QUERY = '(max-width: 767px)';
const RESOLUTIONS = [['2160', '4K (2160p)'], ['1440', '1440p'], ['1080', '1080p'], ['720', '720p'], ['480', '480p'], ['360', '360p']];
// Tributary: which recordings also download their stream from its start
const FROM_START = [
  ['off', 'None'],
  ['manual', 'Streams I record by hand'],
  ['late', 'Also automatic recordings that began late'],
  ['all', 'Every recording'],
];
const CODECS = [['default', 'Default (no preference)'], ['h264', 'H.264/AVC (best compatibility)'], ['h265', 'H.265/HEVC (balanced)']];
// Tributary: the file naming modes; the description of the chosen mode shows under the label.
const NAMING_MODES: Array<[string, string, string]> = [
  ['plexShow', 'Plex TV show (recommended)', 'Each channel is a show, each upload year a season: Channel/Season 2026/Channel - S2026E11271230 - Title [id].mp4. The episode number is the upload date and time (UTC) and is kept when a video is downloaded again. New downloads only.'],
  ['youtarr', "Youtarr's own", 'The filename template and folder options below.'],
];
const MEDIA_FILES: Array<{ key: 'writeVideoNfoFiles' | 'writeChannelPosters' | 'writeVideoFanart' | 'writeBackdropImages'; label: string; description: string }> = [
  { key: 'writeVideoNfoFiles', label: 'Video .nfo files', description: 'Metadata for Kodi, Jellyfin and Emby.' },
  { key: 'writeChannelPosters', label: 'Channel poster.jpg', description: 'Copies the channel thumbnail into each channel folder.' },
  { key: 'writeVideoFanart', label: 'Video fanart', description: 'A -fanart.jpg per video. Some Plex clients (NVIDIA Shield) use it as the background.' },
  { key: 'writeBackdropImages', label: 'Backdrop images', description: 'A backdrop.jpg in video and channel folders, for Jellyfin and Emby.' },
];

/** Settings > Core: folders, downloads, media server files, naming, interface, advanced. */
export const CoreSettingsSection: React.FC<CoreSettingsSectionProps> = ({
  config, deploymentEnvironment, isPlatformManaged, onConfigChange, token,
  filenameTemplateSaveRequirement, onFilenameTemplatePreviewSuccess,
}) => {
  const { hash } = useLocation();
  const phone = useMediaQuery(PHONE_QUERY);
  const [pendingFlat, setPendingFlat] = useState<boolean | null>(null);
  const elfhosted = deploymentEnvironment.platform?.toLowerCase() === 'elfhosted';

  useEffect(() => {
    const id = hash.slice(1);
    if (!id) return;
    document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
  }, [hash]);

  const toggle = (key: BooleanConfigKey) => (event: React.ChangeEvent<HTMLInputElement>) => onConfigChange({ [key]: event.target.checked });
  const switchFor = (key: BooleanConfigKey, extra: Partial<React.ComponentProps<typeof Switch>> = {}) => (
    <Switch id={key} name={key} checked={config[key]} onChange={toggle(key)} aria-describedby={settingDescriptionId(key)} {...extra} />
  );
  const describedBy = (controlId: string) => ({ 'aria-describedby': settingDescriptionId(controlId) });

  return (
    <div className="flex flex-col">
      <p className="text-sm text-muted-foreground">How Tributary downloads videos, and the files it writes next to them.</p>
      <div className="mt-6 flex flex-col gap-8 lg:gap-12">
        <CoreFoldersSection token={token} config={config} deploymentEnvironment={deploymentEnvironment}
          onConfigChange={onConfigChange} />

        <SettingsSection id="downloads" title="Downloads" description="What Tributary downloads, and when.">
          <SettingRow controlId="channelAutoDownload" label="Automatic downloads"
            description="Check enabled channel tabs and auto-download playlists for new videos on a schedule."
            control={switchFor('channelAutoDownload')}>
            <ScheduleSummary scheduleKey="channelDownloadFrequency" value={config.channelDownloadFrequency} />
            {!config.channelAutoDownload && <p className="mt-1 text-[13px] text-muted-foreground">The schedule is idle until you turn this on.</p>}
          </SettingRow>
          <SettingRow controlId="channelFilesToDownload" label="Videos per channel tab and playlist" controlSize="select-compact"
            description="Newest uploads per channel tab, latest additions per playlist. Videos you already have are skipped."
            control={(
              <Select id="channelFilesToDownload" size="small" inputProps={describedBy('channelFilesToDownload')}
                value={config.channelFilesToDownload}
                onChange={(event: SelectChangeEvent<string>) => onConfigChange({ channelFilesToDownload: Number(event.target.value) })}>
                {getChannelFilesOptions(config.channelFilesToDownload).map((count) => (
                  <MenuItem key={count} value={count}>{count} {count === 1 ? 'video' : 'videos'}</MenuItem>
                ))}
              </Select>
            )} />
          <SettingRow controlId="preferredResolution" label="Preferred resolution" controlSize="select-compact"
            description="Tributary takes the closest resolution YouTube has."
            control={(
              <Select id="preferredResolution" size="small" inputProps={describedBy('preferredResolution')}
                value={config.preferredResolution}
                onChange={(event: SelectChangeEvent<string>) => onConfigChange({ preferredResolution: event.target.value })}>
                {RESOLUTIONS.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
              </Select>
            )}>
            {(config.preferredResolution === '1440' || config.preferredResolution === '2160') && (
              <SettingNote tone="warning">
                1440p and 4K come as VP9 or AV1 (remuxed into MP4). Older Plex clients without VP9 or AV1 decoding may transcode.
              </SettingNote>
            )}
          </SettingRow>
          {/* Tributary: Kick clips, Odysee and BitChute offer one format, so the resolution cannot cap them */}
          <SettingRow controlId="shrinkLargeDownloads" label="Shrink downloads that come only in a larger size"
            description="Re-encodes after download to the resolution above, using the processor (or hardware encoding when that is on). It takes time."
            control={switchFor('shrinkLargeDownloads')} />
          <SettingRow controlId="convertDefaultResolution" label="Default size when converting a video" controlSize="select" stackControlOnPhone
            description="Picked first in the Convert dialog, which makes downloaded videos smaller."
            control={(
              <Select id="convertDefaultResolution" size="small" inputProps={describedBy('convertDefaultResolution')}
                value={config.convertDefaultResolution}
                onChange={(event: SelectChangeEvent<string>) => onConfigChange({ convertDefaultResolution: event.target.value })}>
                {RESOLUTIONS.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
              </Select>
            )} />
          <SettingRow controlId="videoCodec" label="Preferred video codec" controlSize="select" stackControlOnPhone
            description="Used when YouTube has it; otherwise Tributary falls back."
            tooltip="Default lets YouTube pick the best codec (typically VP9 or AV1 at 1440p and above)."
            control={(
              <Select id="videoCodec" size="small" inputProps={describedBy('videoCodec')}
                value={config.videoCodec}
                onChange={(event: SelectChangeEvent<string>) => onConfigChange({ videoCodec: event.target.value })}>
                {CODECS.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
              </Select>
            )}>
            <SettingNote tone="info">
              H.264 direct-plays on the most devices (Apple TV HD, iOS, older Rokus), but YouTube only offers it up to 1080p, so it
              overrides a 1440p or 4K resolution.
            </SettingNote>
          </SettingRow>
          <SettingRow controlId="subtitlesEnabled" label="Subtitles"
            description="SRT files when available: manual subtitles first, auto-generated as a fallback."
            control={switchFor('subtitlesEnabled')}>
            {config.subtitlesEnabled && (
              <div className="mt-1 rounded-ui border border-border bg-background px-3.5 py-3">
                <p className="text-[13px] font-medium">Languages</p>
                <SubtitleLanguageSelector value={config.subtitleLanguage} onChange={(value) => onConfigChange({ subtitleLanguage: value })} />
                <p className="mt-2 text-[13px] text-muted-foreground">Videos without subtitles in these languages still download.</p>
              </div>
            )}
          </SettingRow>
          {/* Tributary: live recording (Rumble, Twitch, Kick channels that record live) */}
          <SettingRow controlId="liveCheckMinutes" label="Live check interval (minutes)" controlSize="select-compact"
            description="How often followed channels are checked for a live stream. 1 to 60."
            control={(
              <TextField id="liveCheckMinutes" type="number" size="small" value={config.liveCheckMinutes}
                inputProps={{ min: 1, max: 60, step: 1, ...describedBy('liveCheckMinutes') }}
                onChange={(event) => onConfigChange({ liveCheckMinutes: Number(event.target.value) })} />
            )} />
          <SettingRow controlId="liveMaxRecordings" label="Recordings at the same time" controlSize="select-compact"
            description="Live streams beyond this wait for a free slot. 1 to 10."
            control={(
              <TextField id="liveMaxRecordings" type="number" size="small" value={config.liveMaxRecordings}
                inputProps={{ min: 1, max: 10, step: 1, ...describedBy('liveMaxRecordings') }}
                onChange={(event) => onConfigChange({ liveMaxRecordings: Number(event.target.value) })} />
            )} />
          <SettingRow controlId="liveFromStart" label="Record from the start of the stream" controlSize="select" stackControlOnPhone
            description="Also downloads the stream from its beginning, beside the live recording, and saves that as the episode when it is complete. YouTube, and Twitch channels that keep past broadcasts."
            control={(
              <Select id="liveFromStart" size="small" inputProps={describedBy('liveFromStart')}
                value={config.liveFromStart}
                onChange={(event: SelectChangeEvent<string>) => onConfigChange({ liveFromStart: event.target.value })}>
                {FROM_START.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
              </Select>
            )}>
            <SettingNote tone="info">
              The live check runs every few minutes, so an automatic recording can miss the first minutes of a stream: "began late" means more than 5 minutes in.
              While it runs the stream downloads twice, and both copies use space until the episode is saved. One that stops short is kept in the show's Other folder.
            </SettingNote>
          </SettingRow>
          {config.liveFromStart !== 'off' && (
            <SettingRow controlId="liveFromStartHours" label="Reach back at most (hours)" controlSize="select-compact"
              description="A stream that started longer ago than this, such as an always-on channel, is recorded from now only. 1 to 120."
              control={(
                <TextField id="liveFromStartHours" type="number" size="small" value={config.liveFromStartHours}
                  inputProps={{ min: 1, max: 120, step: 1, ...describedBy('liveFromStartHours') }}
                  onChange={(event) => onConfigChange({ liveFromStartHours: Number(event.target.value) })} />
              )} />
          )}
          <SettingRow controlId="twitchAuthToken" label="Twitch sign-in for 1440p" controlSize="select" stackControlOnPhone
            description="Twitch lists a channel's 1440p (HEVC or AV1) only to a signed-in viewer. Paste the auth-token cookie of a signed-in twitch.tv tab. Leave empty to record at up to 1080p. A token Twitch refuses is skipped for the rest of that recording."
            control={(
              <TextField id="twitchAuthToken" type="password" size="small" autoComplete="off" value={config.twitchAuthToken}
                placeholder="Not set" inputProps={{ ...describedBy('twitchAuthToken'), spellCheck: false }}
                onChange={(event) => onConfigChange({ twitchAuthToken: event.target.value.trim() })} />
            )} />
          <SettingRow controlId="livePreview" label="Watch and clip streams while they record"
            description="Keeps a seekable copy of each recording while it runs, removed when the episode is saved."
            control={switchFor('livePreview')} />
          <SettingRow controlId="hardwareEncoding" label="Hardware encoding for exact cuts"
            description="Encodes exact cuts on an Intel graphics chip through VA-API when /dev/dri is passed to the container, falls back to the CPU. Experimental."
            control={switchFor('hardwareEncoding')} />
          <SettingRow controlId="protectManualDownloads" label="Protect manual downloads"
            description={'Turn on "Protect this download from auto-removal" by default for videos you pick and download yourself. You can still change it for each download. Automatic downloads are not affected.'}
            control={switchFor('protectManualDownloads')} />
          <SettingRow controlId="keepDownloadHistory" label="Keep download history after files are gone"
            description="Videos you delete, or whose files go missing, stay marked as downloaded, so channel downloads and Download all skip them, as in Youtarr. Off: they download again. Videos removed by automatic cleanup always keep the mark."
            control={switchFor('keepDownloadHistory')} />
        </SettingsSection>

        <SettingsSection id="media-server-files" title="Media server files"
          description="Extra files saved next to each download so media servers show full details and artwork.">
          {MEDIA_FILES.map((row) => (
            <SettingRow key={row.key} controlId={row.key} label={row.label} description={row.description} control={switchFor(row.key)} />
          ))}
          <div className={cn('flex items-start gap-2 bg-muted/30 text-[13px] text-muted-foreground', phone ? 'px-4 py-3.5' : 'px-5 py-4')}>
            <Info size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-info" />
            <span>
              For Jellyfin, Kodi and Emby: add your download library as Content Type <strong className="text-foreground">Movies</strong>,
              do not enable the Nfo saver (.nfo files are read automatically), and uncheck all metadata downloaders, since
              Tributary provides the metadata through .nfo files.
            </span>
          </div>
        </SettingsSection>

        <SettingsSection id="naming" title="Naming" description="How files are named and organized.">
          {/* Tributary: file naming mode */}
          <SettingRow controlId="fileNamingMode" label="File naming" controlSize="select" stackControlOnPhone
            description={NAMING_MODES.find(([value]) => value === config.fileNamingMode)?.[2]}
            control={(
              <Select id="fileNamingMode" size="small" inputProps={describedBy('fileNamingMode')}
                value={config.fileNamingMode}
                onChange={(event: SelectChangeEvent<string>) => onConfigChange({ fileNamingMode: event.target.value })}>
                {NAMING_MODES.map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
              </Select>
            )} />
          {/* Tributary: Youtarr's folder option only applies in its own naming mode */}
          {config.fileNamingMode === 'youtarr' && (
          <SettingRow controlId="defaultSkipVideoFolder" label="Flat file structure by default"
            description="Save new downloads directly in the channel folder instead of a folder per video. Channels can override this."
            control={(
              <Switch id="defaultSkipVideoFolder" name="defaultSkipVideoFolder" checked={config.defaultSkipVideoFolder}
                aria-describedby={settingDescriptionId('defaultSkipVideoFolder')}
                onChange={(event) => { if (event.target.checked !== config.defaultSkipVideoFolder) setPendingFlat(event.target.checked); }} />
            )} />
          )}
          <SettingRow controlId="prefixChannelNameInTitle" label="Channel name in embedded title"
            description={'Write the MP4 title as "Channel - Title"; Plex shows it as the video title. New downloads only.'}
            tooltip="Turn it off for a Plex TV Shows library, where the channel is already the show name."
            control={switchFor('prefixChannelNameInTitle')} />
          {/* Tributary: the template only applies in Youtarr's own naming mode */}
          {config.fileNamingMode === 'youtarr' && (
          <SettingRow controlId="videoFilenamePrefix" label="Video filename template"
            description={(
              <>How yt-dlp names video files and per-video folders. Tributary always adds <code className="font-mono">[VIDEO_ID].EXT</code> to file
                names and <code className="font-mono">- VIDEO_ID</code> to folder names so it can find your videos again. New downloads only.</>
            )}
            controlSize="link"
            control={(
              <a href="https://github.com/yt-dlp/yt-dlp#output-template" target="_blank" rel="noopener noreferrer" className="text-[13px] text-primary underline">
                {phone ? 'yt-dlp docs' : 'yt-dlp output template docs'}
              </a>
            )}>
            <VideoFilenameTemplate inputId="videoFilenamePrefix" value={config.videoFilenamePrefix}
              onChange={(value) => onConfigChange({ videoFilenamePrefix: value })} token={token}
              saveRequirement={filenameTemplateSaveRequirement} onPreviewSuccess={onFilenameTemplatePreviewSuccess}
              channelPrefixEnabled={config.prefixChannelNameInTitle} />
          </SettingRow>
          )}
        </SettingsSection>

        <SettingsSection id="interface" title="Interface" description="Applies to everyone who uses this Tributary.">
          <SettingRow controlId="channelVideosHotLoad" label="Infinite scrolling (hot loading)"
            description="Channel lists, channel videos and download history load more as you scroll. Off: page-by-page controls."
            control={switchFor('channelVideosHotLoad')} />
        </SettingsSection>

        <SettingsSection id="advanced" title="Advanced" description="Download staging. Doesn't change where finished files go.">
          <SettingRow controlId="useTmpForDownloads" label="External temp directory"
            description="Download to /tmp first, then move finished files into the library. Faster with slow network storage. Off: a hidden .youtarr_tmp folder inside the downloads folder."
            tooltip={isPlatformManaged.useTmpForDownloads
              ? 'This setting is managed by your platform deployment and cannot be changed.'
              : 'Both options hide unfinished downloads from media servers. Off is faster on local or SSD storage.'}
            badge={isPlatformManaged.useTmpForDownloads ? <Chip label={elfhosted ? 'Managed by Elfhosted' : 'Platform Managed'} size="small" /> : undefined}
            control={switchFor('useTmpForDownloads', { disabled: isPlatformManaged.useTmpForDownloads })} />
        </SettingsSection>
      </div>

      <FlatStructureDialog open={pendingFlat !== null} turningOn={pendingFlat === true} token={token}
        onCancel={() => setPendingFlat(null)}
        onConfirm={() => { onConfigChange({ defaultSkipVideoFolder: pendingFlat === true }); setPendingFlat(null); }} />
    </div>
  );
};
