# Third-party notices

Tributary's own code is released under the MIT License (see LICENSE). It is
built on other projects' code, and its Docker image ships other programs
unchanged. Each keeps its own license.

## Code Tributary is built on

### Youtarr

- Author: Christopher G Dial
- Source: https://github.com/DialmasterOrg/Youtarr
- License: ISC (see LICENSE.md)
- Used for: the server, the web client, the database migrations, the
  documentation and the scripts of this tree. UPSTREAM.md records the release
  it was imported from and what the import changes. Tributary's changes to
  Youtarr's files are marked `// Tributary:`, and its additions are new
  files.
- The `license` field in package.json describes Youtarr's code (ISC). That
  file comes from Youtarr and is kept as it is; it does not describe
  Tributary's additions, which are MIT.

### rumble-downloader

- Author: nullEFFORT
- Source: https://github.com/nullEFFORT/rumble-downloader
- License: MIT (see LICENSE)
- Used for: the origin of the Rumble code in the Python helper (helper/).

## Programs the Docker image runs unchanged

| Program | License | Source |
|---------|---------|--------|
| Node.js, from the node:22-bookworm-slim base image | MIT | https://github.com/nodejs/node |
| npm | Artistic-2.0 | https://github.com/npm/cli |
| yt-dlp (the program in /opt/yt-dlp, and the Python package the helper uses) | Unlicense | https://github.com/yt-dlp/yt-dlp |
| Deno | MIT | https://github.com/denoland/deno |
| Apprise | BSD-2-Clause | https://github.com/caronc/apprise |
| curl_cffi | MIT | https://github.com/lexiforest/curl_cffi |
| streamlink | BSD-2-Clause | https://github.com/streamlink/streamlink |
| MariaDB, in its own container (the mariadb image) | GPL-2.0 | https://github.com/MariaDB/server |

Apprise is installed in /opt/apprise, curl_cffi in /opt/curl_cffi, and
curl_cffi, streamlink and yt-dlp again in /opt/helper-py. Each is installed
from PyPI, and its license file stays beside it in its dist-info folder when
the package ships one. The packages bring in their own dependencies, also
unchanged. Among them are pycountry (LGPL-2.1-only) and certifi (MPL-2.0);
the rest are under permissive licenses such as MIT, BSD and Apache-2.0.

Debian packages, from the base image's own repositories, with their copyright
files under /usr/share/doc/ and their source available from Debian:

- FFmpeg (LGPL-2.1-or-later and GPL-2.0-or-later; Debian's build enables
  GPL parts)
- AtomicParsley (GPL-2.0-or-later)
- curl (curl license), unzip (Info-ZIP license), ca-certificates (MPL-2.0
  and GPL-2.0-or-later) and Python 3 (Python Software Foundation License)
- On x86 (amd64) only, the VA-API drivers for Intel graphics:
  intel-media-va-driver (MIT) and i965-va-driver (MIT, with shaders under
  EPL-1.0 and Apache-2.0)

MariaDB runs in a separate container from the official mariadb image. Tributary
neither changes it nor links against it: it talks to it over the network.

## npm packages

The server's production dependencies (272 packages installed in the image):
MIT 227, ISC 33, Apache-2.0 4 (long, doctrine, swagger-ui-dist, @scarf/scarf),
BSD-2-Clause 2 (dotenv, esutils), BSD-3-Clause 2 (qs, secure-json-parse),
BlueOak-1.0.0 3 (jackspeak, package-json-from-dist, path-scurry) and
Python-2.0 1 (argparse). Each package's license is in its own folder under
node_modules.

The web client is built from its dependency tree (233 packages in its
production tree, and react-icons from the build tools): MIT 222, OFL-1.1 4
(the Fontsource fonts below), Apache-2.0 3 (class-variance-authority, hls.js,
typescript), ISC 2 (lucide-react, @ungap/structured-clone), BSD-3-Clause 1
(react-transition-group) and 0BSD 1 (tslib). Of these:

- hls.js (plays a stream while it records, in the clip editor): Apache-2.0
- lucide-react: ISC
- react-icons: MIT; the platform icons it supplies come from Simple Icons
  (CC0-1.0)
- Fonts Archivo, IBM Plex Sans, Outfit, Roboto Flex and Space Grotesk, through
  Fontsource: SIL Open Font License 1.1. The wordmark's letters are Roboto
  Flex outlines.

## Trademarks

YouTube, Rumble, Twitch, Kick, Odysee, BitChute, Plex, Jellyfin, Emby,
Kodi, Pocket ID, Youtarr and MariaDB are trademarks of their owners.
Tributary is not affiliated with, endorsed or sponsored by any of them; their
names and icons only say which site or program a feature works with.
