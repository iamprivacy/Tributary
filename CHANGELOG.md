# Changelog

All notable changes to this project will be documented in this file.

Tributary started as a fork of [rumble-downloader](https://github.com/nullEFFORT/rumble-downloader) by nullEFFORT, taken from its main branch of 2026-03-29, a few changes after its 1.2.0 release. It is built on [Youtarr](https://github.com/DialmasterOrg/Youtarr)'s whole app (v1.97.2): its server, database and web interface.

## [Unreleased]

### Added
- A **Slate** theme in Settings > Appearance: charcoal surfaces with a thin border, flat bordered buttons, a soft blue for the main action and the selected tab, muted gray table headers and faint lines between rows. It has a light version too, and the other themes are unchanged.
- **Refresh all** on the channels page lists every subscribed channel's videos again, two channels at a time with a pause between them so a large library does not hit the sites all at once. A line under the button shows how many channels are done and what is being listed now, and **Stop** drops the ones still waiting. When YouTube starts limiting your server, the run stops there and says so, rather than asking again for every channel left.
- A video that is not downloaded can be watched from its channel page: open it and press **Watch video** beside Download. Tributary finds the stream with yt-dlp and relays it through your server (YouTube, Rumble, Twitch, Kick and the other sites yt-dlp reads), so nothing is saved until you press Download. A menu in the player picks 360p to 1080p and is remembered in your browser. The stream has no length, so it cannot be skipped through until the video is downloaded. When YouTube answers a lookup with its bot check, Tributary asks again before giving up, and a stream that still cannot start says why under **Unable to stream video**.
- Channel videos show the platform's view count, and can be sorted by it: click **Views** in the table, or pick it from the sort menu of the card and list layouts. A count is kept from the last time the channel was listed, or the video's window was opened; videos with none known sort last.
- YouTube streams record and preview at 1440p or 4K when the streamer sends it. YouTube offers those only in VP9 (sometimes AV1), outside the 1080p feed recordings used to come from, so Tributary now fetches them a segment at a time, from when the recording starts. A stream with nothing above 1080p, or a channel set to 1080p or lower, records as before. Set `TRIBUTARY_YTLIVE=off` in the container's environment to always record YouTube the old way.
- Twitch streams record at 1440p when the streamer sends it (Enhanced Broadcasting, in HEVC or AV1). Twitch only lists 1440p to a signed-in viewer: paste your twitch.tv auth-token cookie in Settings > Core > **Twitch sign-in for 1440p**. Without it, or when Twitch refuses it, recordings stay at up to 1080p.
- The preview of a stream in HEVC, AV1 or VP9 plays in the browser: previews are now kept as fragmented MP4, which carries any codec (a recording whose preview began before this update keeps its MPEG-TS segments). A browser that can't play that codec plays a quality made on your server instead (1080p in the clip editor, 480p on the Live page), and the quality menu says why.
- Downloaded videos can be converted to a lower resolution or to audio only (MP3), from the Videos page or a video's window. A smaller size is downloaded again when the site has one; otherwise the file is re-encoded on your server. A conversion that would make the file bigger keeps the original. Settings > Core > **Default size when converting a video** sets the size picked first.
- The clip editor keeps a queue: **Add to queue** holds each clip you mark so you can change or remove it, and **Cut queue** cuts them all while you keep watching. Turn on **Cut as I add** to cut each one straight away instead. The queue is kept in your browser, so a reload does not lose it.
- A stream's player on the Live page has a quality menu: pick 1080p, 720p, 480p or 360p to watch below the quality it records at, for example on a slow connection. Each lower quality is made on your server, two seconds at a time, only while someone watches it; the recording itself is untouched. The choice is remembered in your browser.
- The clip editor's timeline is a tape: a few minutes of frames slide under a playhead fixed in the middle, with the whole stream above it showing every clip, your marks and where the tape is. Drag the tape or scroll over it to move through the video, press a spot to go there, drag the in and out tabs to trim, or Shift-drag across it to mark a clip. Pick 1, 6 or 30 minutes across; the choice is remembered in your browser.
- The clip editor shows how loud the video is as a meter ribbon under the tape's frames, and faintly along the whole stream: the left channel above the line and the right below (matching halves mean the sound is mono), coloured green while quiet, yellow as it gets loud and red at the loudest, like an audio editor's meter. Your server reads both channels five times a second, once for a saved video (and keeps it), and a few seconds behind as a recording goes.
- A stream opened to watch starts with its sound on at half volume. A browser that only lets it start muted shows **Turn sound on**, and the sound also comes on at your first click or key press.
- Queued downloads and conversions pick up where they left off after a restart. A download a restart cut off queues the videos it had not finished first in line.

### Fixed
- The frame shown when you hover the clip editor's timeline no longer has a play button over it in some browsers. It is now drawn as a still picture.
- That frame sits right above the strip you are hovering. Over the tape it used to float above the ruler and the stream bar, far from the frames.
- A recording's preview no longer stops with "The preview could not be played (levelLoadError)" after a minute or so in the clip editor, most often at a lower quality. Its playlist and segments counted against the general limit of 100 requests a minute, which the player and the tape's frames used up between them.
- Kick past broadcasts download again: yt-dlp's own Kick support is tried first, since Kick stopped listing some broadcasts where Tributary looked for them.
- The download progress bar shows real progress for Rumble, Twitch, Kick, Odysee and BitChute videos, instead of only animating.
- Tributary runs as root, with a warning in its log, when its account cannot write to its folders (seen on Synology), instead of stopping with "permission denied".
- The database keeps its files in a Docker volume in every compose file, since a shared folder on Synology refuses MariaDB's account. It also starts with Youtarr's InnoDB options.
- Messages name the site a channel, video or link is on, instead of saying YouTube for every platform.
- Security updates for the server's dependencies (ws, qs, ip-address, fast-copy).
- A download job with more than 200 links lists the links around the one downloading in the queue. It used to list only its first 200, so a long job looked stuck at "200 of 1000 done". A channel check lists the newest 60 videos it found, not the first 60.
- A video no longer shows as stalled while its audio downloads after its video: each file yt-dlp starts now restarts the stall check.
- A playlist switched between a Plex playlist and a Plex collection (in Settings, or by its Download Type) no longer leaves the old one behind in Plex. The new one is made first, then the old one is removed.
- A video with a brace in its title, such as "Live {Replay}", counts once when yt-dlp skips it, not twice.
- A video whose title contains "poster" or "thumbnail" (say "The imposter") shows as downloading its video, not its thumbnail.
- The Health page no longer times out on the helper when the graphics chip hangs on its test encode: each test now stops after 10 seconds, so both fit in the page's 30.

### Changed
- Live recordings take the best quality a stream offers, unless the channel has a quality of its own. The default resolution for downloads (1080p unless changed) no longer caps them. A YouTube stream captured from its start can now be saved at 1440p or 4K, since those are only offered in VP9; the live recording and its preview now go that high too.
- Saved recordings in HEVC are tagged so Apple devices and Plex play them.
- The helper's yt-dlp is 2026.12.6 and streamlink is 8.6.3.
- The clip editor's timeline shows the current time in a bubble that follows the playhead, and a faint block for every clip of the video, coloured by whether it is queued, being made, done or failed.
- The Synology compose file fetches the newest image every time the project is built in Container Manager (`pull_policy: always`), so updating is Stop, Build, Start.
- Plex episode numbers read as the upload date and time: S2026E11271230 is 27 November at 12:30 UTC, instead of a number ending in a 15-minute slot of the day. New downloads only; files already numbered keep their numbers.
- Videos whose files are gone download again. Before, a video you deleted, that went missing, or that you emptied from the trash stayed marked as downloaded for good, so channel downloads and Download all skipped it. Now the mark goes before the next download starts. Videos removed by automatic cleanup and ignored videos keep it. Settings > Core > **Keep download history after files are gone** brings back the old behaviour.
- The database runs on MariaDB 11.4 instead of 10.3, which no longer gets fixes. An update changes only the app image, so an existing install keeps 10.3 until three lines of its compose file are changed: see "Moving an existing install to MariaDB 11.4" in the install and Synology guides, which start with saving a dump using `mysqldump`, since the upgrade cannot be undone. The database is then upgraded in place on the next start. Backup and restore commands now use `mariadb-dump` and `mariadb`, since 11.4 has no `mysqldump` or `mysql`.
- A channel page shows a Skipped chip on videos still marked as downloaded without a file: tap it twice to forget the mark, or select several and choose Forget history. Settings > Maintenance > **Forget download history** clears every such mark at once, including ones left by earlier versions.

## [0.0.1] - 2026-12-01

The first release, and an experimental one: it is published for testing, not for general use. Expect bugs and changes that break things between versions, and keep your own backups.

### Youtarr's app underneath
- The server, database and web interface are Youtarr's, so its features come with it: the download queue and history, scheduling, automatic removal, storage limits, SponsorBlock, notifications, RSS feeds, Jellyfin and Emby, the Sonarr and Radarr bridge, API keys and watch status sync.
- Settings, cookies and yt-dlp updates are Youtarr's too, and Tributary now follows Youtarr's releases.
- The header's update marker and the Changelog page show Tributary's own releases and this file.
- Tributary's Material 3 look, in dark mode, is the default; Youtarr's Linear, Flat and Playful themes stay a choice in Settings > Appearance.
- Backups: stop the containers and copy the `data` folder, or dump the database (see the install guides).

### Platforms
- Rumble, Twitch, Kick, Odysee and BitChute channels join YouTube, and a single video downloads from any site yt-dlp supports.
- Links are cleaned of tracking tags before anything is requested.
- Twitch and Kick past broadcasts that are about to expire download first. Kick past broadcasts download through Kick's own playlist.
- Twitch and Kick channels can also take their clips.
- Sites that offer only one size (Kick clips, Odysee, BitChute) can be shrunk to the chosen resolution after download, with an option in Settings that is off by default.

### Live recording and clips
- Records YouTube, Rumble, Twitch and Kick streams as they happen, resumes after a restart, and joins the parts at the end. Activity shows each recording with a Stop button.
- The clip editor and the Clips page cut clips from a recording or any downloaded video. Clips land in the show's Other folder, so Plex lists them as extras.
- Exact cut can use an Intel graphics chip (experimental, and not yet tried on a real one); it says why when it falls back to the processor.

### Library for Plex
- Plex TV show naming is the default for new installs: one show per channel, one season per year, one episode per upload, numbered by upload time. Numbers never change, even after a delete and a new download. Youtarr's own naming stays a choice in Settings.
- A channel whose name another platform's channel already uses gets its own folder, for example "xQc (Kick)".
- Each playlist becomes a Plex smart collection, newest first, or a regular collection in the playlist's order. Youtarr's own Plex playlists stay a choice.
- A deleted video can be downloaded again from its row on every platform.

### Creators and health
- Creators link one person's channels across platforms, with filters on Channels and Videos.
- Settings > Maintenance shows each platform's last check, with a Test button, next to the tool versions.

### Sign-in and install
- Sign in with Pocket ID (or another OpenID Connect provider), with a setting to turn the password form off.
- A placeholder password never signs in. The sign-in lockout counts each address, changing the password signs out every other session, and the web pages are sent with a content security policy.
- Tributary runs as the owner of the videos folder, so the files are yours; the compose file drops the container's extra capabilities.

## [1.2.0] (rumble-downloader) - 2026-03-04

### Added
- **Rumble embedJS API extractor** (#6): Direct API calls for faster Rumble metadata, bypasses Cloudflare
- **Optional authentication** (#7): Session-based login with `AUTH_USERNAME`/`AUTH_PASSWORD` env vars
- **Timestamp clipping** (#8): Download specific segments with start/end timestamps via `/api/videos/<id>/clip`
- **Discord notifications** (#9): Webhook alerts for downloads, new videos, and errors via `DISCORD_WEBHOOK_URL`
- **Audio-only mode** (#20): Per-channel MP3 extraction with FFmpegExtractAudio postprocessor
- **Database migrations**: Flask-Migrate/Alembic for safe schema upgrades
- New model columns: `Channel.audio_only`, `Video.clip_start`, `Video.clip_end`
- Audio-only toggle in channel settings UI
- Logout link in navbar when authenticated
- `/api/videos/<id>/clip` endpoint for timestamp clipping

### Changed
- Scheduler uses Rumble extractor for Rumble channels instead of yt-dlp
- Download pipeline passes `audio_only`, `clip_start`, `clip_end` through to downloader
- Dockerfile copies `migrations/` directory and runs `flask db upgrade` before gunicorn
- `docker-compose.yml` documents new env vars (auth, Discord, commented out by default)

## [1.1.0] (rumble-downloader) - 2026-03-04

### Fixed
- **Duplicate scheduler** (#3): Changed gunicorn from 2 workers to 1 worker + 8 threads, added fcntl file lock
- **Scheduler startup race** (#4): Replaced `@app.before_request` hook with direct `scheduler.start()` in `create_app()`
- **Queue shows video ID** (#5): Active downloads now display video title instead of numeric ID
- **Cloudflare 403 blocks** (#19): Added `curl-cffi` with `impersonate: chrome` for TLS fingerprint bypass

## [1.0.0] (rumble-downloader) - 2026-02-28

### Added
- Initial release
- YouTube and Rumble channel monitoring
- Smart clip detection and filtering
- Concurrent downloads with priority queue
- Web UI with real-time queue control
- SQLite database for video tracking
- Docker container with gunicorn
