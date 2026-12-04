> [!CAUTION]
> **Experimental: not ready for general use.** This is an early test build, published so it can be tested. Please don't install it yet unless you are helping to test it. Expect bugs and changes that break things between versions, and keep your own backups of anything it touches.

# Tributary

Tributary archives channels from YouTube, Rumble, Twitch, Kick, Odysee and BitChute on your own server. It is built on [Youtarr](https://github.com/DialmasterOrg/Youtarr), a self-hosted downloader that follows channels and playlists, downloads new videos on a schedule and keeps them organized for Plex, Jellyfin, Emby and Kodi. Tributary adds the other platforms, live recording, clips and Pocket ID sign-in, and files everything as a TV library: one show per channel, one season per year, one episode per upload.

> **Use it responsibly.** Tributary is for keeping your own copies of videos you are allowed to keep. Downloading may break a site's terms of service, and copyright law where you live still applies to everything it saves. You are responsible for what you download and how you use it. Tributary comes with no warranty (see [LICENSE](LICENSE)), and it is not affiliated with or endorsed by any of the sites it works with.

Like Tributary? You can support it on [Buy Me a Coffee](https://buymeacoffee.com/iamprivacy).

## Features

- **Six platforms in one place**: YouTube, Rumble, Twitch and Kick channels. Odysee and BitChute channels, and single links from other sites yt-dlp supports, work through yt-dlp alone and are not tested the way the first four are
- **Search every site at once**: the channel search bar looks on all platforms, exact matches first, with Subscribe on each result
- **Plex TV show layout**: each channel is a show, each year a season and each video an episode with a stable number, so episodes sort in upload order. Posters, banners, thumbnails and embedded metadata. Youtarr's own naming stays available as a setting. A channel can hide its year seasons in Plex and list its videos newest first, and a channel whose folder name another platform's channel already uses gets its platform in the name, such as `xQc (Kick)`
- **Playlists as smart collections**: a followed playlist becomes a Plex smart collection, newest first, instead of a fixed list
- **Live recording**: records YouTube, Rumble, Twitch and Kick streams as they happen, with Twitch's ads left out, as episodes of the channel's show. Watch a stream while it records and cut a clip from it
- **Clips**: Twitch and Kick clips per channel, and an editor that clips any download or recording, saved as the show's extras. Mark several clips while you watch, change them in a queue, then cut them all at once (or as you add them); the timeline shows each clip as queued, being made, done or failed
- **Convert downloads to save space**: make downloaded videos a lower resolution or audio only (MP3). Tributary downloads the smaller size again when the site has it and re-encodes on your server when it doesn't; a conversion that would come out bigger keeps the original
- **Deleted videos download again**: a video whose file is gone loses its "downloaded" mark before the next download, so channel downloads pick it up again. Videos removed by automatic cleanup and ignored videos stay skipped, and a setting brings back Youtarr's keep-forever behaviour
- **Survives restarts**: queued downloads and conversions carry on after an update or a reboot, and a download that was cut off queues its unfinished videos first
- **Cookies only when needed**: downloads run without cookies, and a video that asks for sign-in or fails a bot check is tried once more with them. Members-only videos are skipped unless a channel's **Download members-only videos** switch is on
- **Download queue**: the Downloads page lists each channel's queued videos under a card for the one downloading now, with a progress bar that shows what is going on
- **Creators**: link one person's channels across platforms
- **Platform health**: in Settings, each platform's last working check and download, with a test button
- **Sign-in with Pocket ID** or another OpenID Connect provider, next to or instead of a name and password
- **Youtarr underneath**: scheduling, quality per channel, cookies, SponsorBlock, notifications, media server refresh, auto-cleanup and the API, all as Youtarr has them
- **Runs where Docker runs**: two containers (Tributary and MariaDB) for 64-bit x86 and ARM

## Quick start

Tributary runs anywhere Docker does: a Linux server or PC, a NAS, or Docker Desktop on a Mac or Windows PC. Make two folders, download one file, change four lines and start it.

- [Install guide](docs/install.md) for any Docker host
- [Synology guide](docs/synology.md) for Container Manager, with no terminal

## Settings worth knowing

Most are in the web interface under **Settings**.

- `fileNamingMode`: `plexShow` (the default) names files as the Plex TV show layout; `youtarr` keeps Youtarr's own naming. With `plexShow`, a video's file is named `Channel - S2026E11271230 - Title [id].mp4` inside `Channel/Season 2026/`. The episode number is the upload month and day, then the upload time in UTC (here 27 November, 12:30), so it never changes once given. Clips go in the show's `Other` folder.
- `plexPlaylistOutput`: `smartCollection` (the default), `collection` or `playlist`: what a followed playlist becomes in Plex.
- Live and clips: **Record live streams** and **Include clips** are switches on each channel's settings. Settings > Core has **Watch and clip streams while they record**, which keeps a second copy of the stream to scrub in, at about as much disk again as the recording; turn it off to save the space.
- Hardware encoding: **Hardware encoding for exact cuts** in Settings > Core (see below).
- Converting: **Default size when converting a video** in Settings > Core (720p unless changed) is picked first in the Convert dialog. See [Converting Downloaded Videos](docs/USAGE_GUIDE.md#converting-downloaded-videos).
- Faster streams: **Parallel Connections** in Download Performance (default 4) fetches pieces of HLS and DASH streams, as on Rumble, Twitch and Kick, at once.
- Cookies: **Only use cookies when a video needs them** in Cookie Configuration (on by default); turn it off to send cookies with every download. Each channel has **Download members-only videos** (off by default) and **Seasons in Plex** in its settings.
- Shrinking: **Shrink downloads that come only in a larger size** in Settings > Core (off by default) re-encodes Kick clips, Odysee and BitChute downloads to the chosen resolution.
- Download history: **Keep download history after files are gone** in Settings > Core (off by default) keeps Youtarr's behaviour, where a deleted video is never downloaded again. Settings > Maintenance > **Forget download history** clears the marks left on videos whose files are gone.

## Environment variables

Tributary's own variables, set in the compose file. Youtarr's are in [docs/ENVIRONMENT_VARIABLES.md](docs/ENVIRONMENT_VARIABLES.md).

| Variable | What it does |
|----------|--------------|
| `PUID`, `PGID` | Run as this user and group id. Unset, Tributary runs as the owner of the videos folder. If that account cannot write to Tributary's folders (Synology's folder permissions can refuse it), Tributary runs as root, as Youtarr does, and says so in its log |
| `PUBLIC_URL` | The address you open Tributary at, such as `https://tributary.example.com`. Needed for Pocket ID; the callback address is built from it only |
| `OIDC_ISSUER` | Your OpenID Connect provider's address (Pocket ID's `APP_URL`) |
| `OIDC_CLIENT_ID` | The client's id |
| `OIDC_CLIENT_SECRET` | The client's secret |
| `OIDC_PROVIDER_NAME` | The name on the sign-in button. Default `Pocket ID` |
| `OIDC_ALLOWED_GROUPS` | Optional: comma-separated groups; the user must be in one |
| `LOCAL_LOGIN` | `false` removes the name and password form. Honoured only while the provider is set up |
| `TRIBUTARY_HELPER` | Path of the Python helper for the other platforms. Default `helper/cli.py` in the image |
| `VAAPI_DEVICE` | The graphics device for hardware encoding, if not the first `/dev/dri/renderD*` |

## Sign-in with Pocket ID

Tributary can sign you in with [Pocket ID](https://pocket-id.org) (passkeys) or any other OpenID Connect provider, instead of or next to a name and password.

1. In Pocket ID, go to **Administration > OIDC Clients** and click **Add OIDC Client**. Name it Tributary, keep it a confidential client (not a public one; Tributary has a backend, and uses PKCE as well), and add the callback URL `<PUBLIC_URL>/auth/oidc/callback`, for example `https://tributary.example.com/auth/oidc/callback`. Copy the client secret when it is shown; Pocket ID shows it only once.
2. On the client's **Access** tab, under **Allowed User Groups**, choose the groups that may use Tributary (a new client admits nobody until you do). This is the main control; `OIDC_ALLOWED_GROUPS` is an optional second check in Tributary.
3. Set `PUBLIC_URL`, `OIDC_ISSUER` (your Pocket ID address), `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` in the compose file. Tributary's container must reach the provider's address itself, since it fetches tokens from it directly. Start Tributary again.
4. The sign-in screen now has **Sign in with Pocket ID**. Once it works you can set `LOCAL_LOGIN=false` to remove the password form; it stays on while the provider isn't set up, so a mistake never leaves Tributary open.

Keep the `AUTH_PRESET_USERNAME` and `AUTH_PRESET_PASSWORD` lines even with `LOCAL_LOGIN=false` (or a name and password saved earlier): Tributary does not open until a local sign-in exists. Sessions are Youtarr's (a token in the browser, valid for seven days). Signing out ends the Tributary session only: there is no provider sign-out yet.

## Hardware Encoding

> **Experimental and untested.** Hardware encoding has not yet been tried on a real Intel chip. It falls back to the CPU whenever it fails, so turning it on can't stop clips being made; please report whether it works on yours.

Only an **Exact cut** clip re-encodes video. Downloads, recordings, the live preview and instant clips are copies and need next to no processing power, so hardware encoding changes nothing for them. On a computer with an Intel graphics chip (Quick Sync), exact cuts can be encoded on the chip instead of the CPU, which is faster and leaves the CPU free for downloads and recordings:

1. Pass the chip to the container: remove the `# ` from the two `devices:` lines in the compose file (`/dev/dri:/dev/dri`) and recreate the container. The start script joins the group that owns the device, so no extra permissions are needed.
2. Turn on **Hardware encoding for exact cuts** in Settings > Core.
3. Settings > Maintenance & Rescan shows **Hardware encoding** as working, with the device it uses, or the reason it can't be used.

It uses ffmpeg's VA-API encoder (`h264_vaapi`) with Intel's drivers, which the x86 image includes; the ARM image has no drivers for it. If an encode on the chip fails, the clip is encoded on the CPU instead and the activity log says why. Many NAS processors, such as Xeon and Atom models, have no graphics chip and so no Quick Sync; `/dev/dri` is then missing.

## Documentation

These guides come from Youtarr and describe the shared base. They use Youtarr's names for things, such as the container `youtarr`, its database `youtarr-db`, port 3087 and the `./start.sh` scripts: with Tributary's compose files the containers are `tributary` and `tributary-db` and the port is 5050. They also name MariaDB 10.3 and its `mysql`, `mysqldump` and `mysqladmin` programs; Tributary's database is 11.4, where these are `mariadb`, `mariadb-dump` and `mariadb-admin`. For installing and backing up Tributary, use the two guides above.

### Setup & Configuration
- [Installation Guide](docs/INSTALLATION.md) - Install methods, initial setup, and updating
- [Usage Guide](docs/USAGE_GUIDE.md) - Step-by-step tutorials for common tasks
- [Sonarr and Radarr](docs/SONARR_RADARR.md) - Use Tributary as an indexer and download client for Sonarr and Radarr
- [Configuration Reference](docs/CONFIG.md) - All configuration options
- [Download Folder Structure](docs/YOUTARR_DOWNLOADS_FOLDER_STRUCTURE.md) - How files are named and organized on disk
- [Environment Variables](docs/ENVIRONMENT_VARIABLES.md) - Docker environment settings
- [Authentication Setup](docs/AUTHENTICATION.md) - Security and access control

### Media Server Setup
- [Media Servers Overview](docs/MEDIA_SERVERS.md) - Comparison and quick start
- [Plex Integration](docs/media-servers/plex.md) - Full Plex setup guide
- [Kodi Setup](docs/media-servers/kodi.md) - Kodi configuration
- [Jellyfin Setup](docs/media-servers/jellyfin.md) - Jellyfin integration
- [Emby Setup](docs/media-servers/emby.md) - Emby configuration
- [Media Server Playlists](docs/MEDIA_SERVER_PLAYLISTS.md) - Sync subscribed playlists to Plex, Jellyfin, and Emby

### Platform Guides
- [Synology NAS](docs/platforms/synology.md) - DSM 7+ optimized setup
- [Portainer](docs/platforms/portainer.md) - Stack setup that keeps your data in folders you choose
- [External Database](docs/platforms/external-db.md) - Using existing MariaDB/MySQL

### Advanced Topics
- [Backup & Restore](docs/BACKUP_RESTORE.md) - Backup your configuration and database, restore to new systems
- [Database Management](docs/DATABASE.md) - Database configuration and maintenance
- [Docker Configuration](docs/DOCKER.md) - Advanced Docker settings
- [Development Guide](docs/DEVELOPMENT.md) - Contributing, development setup, and using bleeding-edge dev builds
- [API Integration](docs/API_INTEGRATION.md) - API keys, the bookmarklet, phone shortcuts, and dashboards (Homarr, LobsterBoard)
- [External API](docs/EXTERNAL_API.md) - Opt-in API (off by default) that lets other apps browse your library and request videos or channels, with per-key permissions and approvals
- [Gluetun Integration](docs/GLUETUN_INTEGRATION.md) - Gluetun VPN integration

### Help & Support
- [Troubleshooting Guide](docs/TROUBLESHOOTING.md) - Common issues and solutions
- [GitHub Issues](https://github.com/iamprivacy/tributary/issues) - Report bugs or request features

## Upstream

Tributary tracks Youtarr releases: Youtarr's code is imported as it is, with Tributary's changes marked `// Tributary:` or kept in new files, and merged into this tree. [UPSTREAM.md](UPSTREAM.md) records the Youtarr release this tree is based on, what the import changes, and how to update.

## License

Tributary's own code is under the MIT License, see [LICENSE](LICENSE). The Youtarr code it is built on is under the ISC License, see [LICENSE.md](LICENSE.md). [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) lists everything else the Docker image ships and its licenses.
