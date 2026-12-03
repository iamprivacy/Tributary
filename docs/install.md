# Install Tributary with Docker

Tributary runs as two Docker containers, Tributary itself and its database (MariaDB), on anything that runs Docker with Compose: a Linux server or PC, a NAS, a mini PC, or Docker Desktop on a Mac or Windows PC. This guide uses a terminal. On a Synology NAS, the [Synology guide](synology.md) does the same in Container Manager without one.

> **Experimental: not ready for general use.** This is an early test build, published so it can be tested. Please don't install it yet unless you are helping to test it. Expect bugs and changes that break things between versions, and keep your own backups of anything it touches.

## Before you start

- A 64-bit computer: x86 (Intel or AMD, `amd64`) or ARM (`arm64`, such as a Raspberry Pi 4 or 5 running a 64-bit system, or an Apple silicon Mac). 32-bit systems are not supported.
- Docker with the Compose plugin. Follow Docker's own install guide for your system ("Install Docker Engine" for Linux, "Docker Desktop" for Mac and Windows). `docker compose version` prints a version when it is ready.
- Space for the videos. Video takes a lot of room: a channel can run to hundreds of gigabytes.

So far Tributary has been tested on a Mac. Other systems, a Synology NAS included, should work the same way but are not tested yet: if something here doesn't match what you see, please open an issue.

## Step 1: Make two folders

```bash
mkdir -p ~/tributary/data ~/tributary/downloads
cd ~/tributary
```

`data` holds Tributary's settings. Docker fills it: you will find `config`, `jobs` and `images` inside it after the first start. The database keeps its files in a Docker volume, so it needs no folder. `downloads` is the videos folder.

Make both yourself, as your own user. Tributary runs as the user that owns the videos folder, so the files it makes belong to you. A folder Docker has to create is owned by root, and Tributary then runs as user `1000`.

To keep the videos somewhere else, such as a large disk, make that folder instead of `downloads` and use its path in step 3.

## Step 2: Download the compose file

```bash
curl -fLO https://raw.githubusercontent.com/iamprivacy/tributary/main/docker-compose.yml
```

Or open [`docker-compose.yml`](../docker-compose.yml) on GitHub, copy it, and save it as `docker-compose.yml` in the folder from step 1.

## Step 3: Change four lines

Open `docker-compose.yml` in a text editor. The lines to change are at the top, each marked `CHANGE`. Replace only the part after the `=` (or, for the folder, the part before the `:`), and keep the spaces at the start of each line as they are.

| Line | Change it to |
|------|--------------|
| `- AUTH_PRESET_USERNAME=admin` | The name you want to sign in with (1 to 32 characters) |
| `- AUTH_PRESET_PASSWORD=change-this-password` | A password of your own, 8 to 64 characters |
| `- TZ=America/New_York` | Your time zone, such as `Europe/London` ([list of time zones](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones)) |
| `- ./downloads:/usr/src/app/data` | Leave it, or put the full path of your videos folder before the `:`, such as `/mnt/media/Tributary:/usr/src/app/data` |

For the name and password, use letters, numbers, `-` and `_` only. The characters `$`, `#`, `:`, quotes and spaces have a meaning in this file and will break it.

Tributary refuses the password `change-this-password`. If you leave it, the log says "The password is still the placeholder. Change AUTH_PRESET_PASSWORD in the compose file, then start Tributary again.", and the sign-in page shows Tributary's first-time setup screen instead of the password form. Change the line and run `docker compose up -d` again. A name or password outside the lengths above is ignored, with a warning in the log.

The two `AUTH_PRESET` lines set the sign-in **every time Tributary starts**. To change the password later, change it on that line. If you would rather manage the name and password in the web interface, remove both lines after the first start: the sign-in stays saved in `data/config`, and **Settings** can change it.

The database values lower in the file need no change. The database cannot be reached from outside this project.

## Step 4: Start it

```bash
docker compose up -d
```

Docker downloads Tributary and the database, which takes a few minutes the first time. `docker compose ps` shows both containers running, and both as `healthy` after a minute or so. On the very first start Tributary may restart once while the database sets itself up. That is normal.

## Step 5: Sign in

Open `http://<the computer's address>:5050` in your browser, such as `http://192.168.1.20:5050`, or `http://localhost:5050` on the same computer. Sign in with the name and password from step 3, then add your first channel on the **Channels & Playlists** page.

## Step 6: Show the videos in Plex (optional)

In Plex, add a library of the type **TV Shows** and point it at the videos folder from step 1. Each channel appears as a show, each year as a season and each video as an episode. Jellyfin, Emby and Kodi read the same folder. If Plex runs in another container, mount the videos folder at the same path in both.

## Opening Tributary to the internet

Tributary can delete your downloads, so anyone who signs in can too. To reach it from outside your home:

1. **Put a reverse proxy with HTTPS in front**, such as Caddy, Nginx Proxy Manager, Traefik or your NAS's own, forwarding to port 5050 of this computer. The proxy must also pass WebSocket connections on, or live download progress will not show: Caddy and Traefik do it by themselves, Nginx Proxy Manager has a **Websockets Support** switch. Forward only port 443 on your router to the proxy. Never forward 5050: that is plain http, and passwords would cross the internet readable.
2. **Tell Tributary about the proxy.** In the compose file, remove the `# ` from `TRUST_PROXY=1` and set it. Without it, every visitor looks like the proxy: a stranger's five wrong passwords lock you out of signing in too. The proxy must pass `X-Forwarded-For` and `X-Forwarded-Proto` on; most do so by default.
3. **Use a long random password**, or sign in with Pocket ID: remove the `# ` from `PUBLIC_URL` and the three `OIDC_` lines, fill them in (`PUBLIC_URL` is the address you open Tributary at, such as `https://tributary.example.com`), and once the button works add `LOCAL_LOGIN=false`. See [Sign-in with Pocket ID](../README.md#sign-in-with-pocket-id) in the README.
4. **Publish the port to this computer only**, if the proxy runs on the same computer, so nothing else on your network reaches plain http: change `- "5050:3011"` to `- "127.0.0.1:5050:3011"`.

Over HTTPS Tributary tells browsers to keep using HTTPS for a year (HSTS).

**A two-minute check** once it is running:

- From outside your home (a phone off Wi-Fi), sign in with a wrong password five times. The sixth try, even with the right password, must be refused for 15 minutes. Then sign in from home: it must still work, because the lockout counts each visitor's own address. If home is locked out too, `TRUST_PROXY` is not set or the proxy does not pass `X-Forwarded-For`.
- `curl -sI https://tributary.example.com/` must show `Strict-Transport-Security` and `Content-Security-Policy` among the headers.
- `http://<your public address>:5050` must not open from outside.

## Using a NAS or server app instead of a terminal

Many NAS systems and server tools have a screen for compose files, such as Portainer's stacks, or the "project", "stack" or "YAML" screens of NAS container apps. On those:

1. Make the `data` and videos folders with the NAS's file manager, signed in as your own account.
2. Paste `docker-compose.yml` into the compose screen.
3. Change the four lines as in step 3. Use full paths on every volume line, such as `/share/Media/Tributary:/usr/src/app/data`, `/share/Container/tributary/data/config:/app/config`, and likewise for `jobs`, `images` and `db`, since a pasted file may not have a folder of its own for `./data` to point to.
4. Deploy it, then sign in as in step 5. If port 5050 is taken, change the first `5050` in `- "5050:3011"` to another number and use that in the address.

## Updating

If [Watchtower](https://github.com/nicholas-fedor/watchtower) runs with `WATCHTOWER_LABEL_ENABLE=true`, there is nothing to do: the compose file marks Tributary for it. To update by hand, from the folder with `docker-compose.yml`:

```bash
docker compose pull
```

```bash
docker compose up -d
```

Downloads that were running carry on after the restart, and database changes are made on start. Your videos, database and settings stay in the folders from step 1.

An update changes only the Tributary image. If your `docker-compose.yml` was made before December 2026, its database still runs MariaDB 10.3: move it to 11.4 once, as below.

## Moving an existing install to MariaDB 11.4

Check first: in `docker-compose.yml`, the `tributary-db:` block says `image: mariadb:10.3`. If it already says `mariadb:11.4`, there is nothing to do. The upgrade cannot be undone, so save the database first. Run everything from the folder with `docker-compose.yml`.

1. **Save a dump**, with the root password as in [Backing up](#backing-up). The 10.3 database has `mysqldump`, not `mariadb-dump`:

   ```bash
   docker compose exec -T tributary-db mysqldump -u root -p<the root password> tributary > data/tributary-10.3.sql
   ```

   Then check it. This must print a line starting with `-- Dump completed`; anything else means there is no backup, so do not go on:

   ```bash
   tail -n 1 data/tributary-10.3.sql
   ```

2. **Stop the project**, and let it stop on its own:

   ```bash
   docker compose stop
   ```

3. **Change three lines together** in the `tributary-db:` block of `docker-compose.yml`:
   - `image: mariadb:10.3` becomes `image: mariadb:11.4`;
   - under `environment:`, add the line `- MARIADB_AUTO_UPGRADE=1`, lined up with the other `- MYSQL_...` lines;
   - in the `test:` line under `healthcheck:`, `"mysqladmin"` becomes `"mariadb-admin"`.

   You may also remove `, '--innodb-large-prefix=ON'` from the end of the `command:` line; 11.4 only prints a warning about it.
4. **Start it again:**

   ```bash
   docker compose up -d
   ```

   Then `docker compose logs tributary-db` shows `Finished mariadb-upgrade`. Tributary opens as before, with your channels and history.

Keep `tributary-10.3.sql` until you are sure all is well. It loads into 11.4 with the restore line in [Backing up](#backing-up); a dump made after the upgrade does not load into 10.3.

## Changing a setting later

Edit the line in `docker-compose.yml`, then run `docker compose up -d` again. The optional settings are in the lower part of the file: remove the `# ` in front of a line and fill in your value. The [README](../README.md) lists them; most Tributary settings are in the web interface under **Settings**.

## Hardware encoding (optional)

On a computer with an Intel graphics chip, exact-cut clips can be encoded on the chip instead of the CPU. Remove the `# ` from the two `devices:` lines in `docker-compose.yml`, run `docker compose up -d`, and turn on **Hardware encoding for exact cuts** in Settings > Core. It is experimental: see [Hardware Encoding](../README.md#hardware-encoding) in the README.

## Backing up

Tributary's settings are in the `data` folder. Its database, with your channels and history, is in a Docker volume, so save it as a file first. This works while Tributary runs; replace `<the root password>` with the value of `MYSQL_ROOT_PASSWORD` in the compose file (`tributary-root-internal` unless you changed it):

```bash
docker compose exec -T tributary-db mariadb-dump -u root -p<the root password> tributary > data/tributary.sql
```

Then copy the whole `data` folder, which now holds the dump too. The videos folder is separate: back it up as well.

To restore a dump into a running project, with the same password:

```bash
docker compose exec -T tributary-db mariadb -u root -p<the root password> tributary < data/tributary.sql
```

To move to a new computer, put the copied `data` folder in place, start the project, and restore the dump as above.

On a database still on MariaDB 10.3 (see [Moving an existing install to MariaDB 11.4](#moving-an-existing-install-to-mariadb-114)), the programs are called `mysqldump` and `mysql`. With the other names the line fails and still leaves a small `tributary.sql` holding only an error: a good dump ends with a line starting `-- Dump completed`.

## If something goes wrong

`docker compose logs tributary` shows what Tributary did and any errors.

- **"The password is still the placeholder".** Change the `AUTH_PRESET_PASSWORD` line as described in step 3, then `docker compose up -d`.
- **Sign-in is refused although the password is right.** The password probably contains one of the characters listed in step 3. Pick one without them.
- **Downloads fail with a permission error.** Look for the line `Running as uid ...` in the log. It should end with `(the owner of /usr/src/app/data)`. If Docker created the videos folder, it belongs to root: make it yourself (step 1), or set `PUID` and `PGID` in the optional part of the file to your user's ids (`id -u` and `id -g`). A line starting `Warning: could not change the owner` means some files in the folders could not be handed over: check who owns them. On a Mac or Windows PC the folder may show as root's (seen on a Mac), so the line can read `Running as uid 1000, gid 1000` without the owner and the files still end up yours.
- **The page doesn't open.** Check that `docker compose ps` shows Tributary running, that you used `http://`, not `https://`, and that no firewall blocks port 5050. If another program uses port 5050, change the first `5050` in `- "5050:3011"` to another number.
- **The database is not healthy.** `docker compose logs tributary-db` says why. "Permission denied" on `/var/lib/mysql` means the compose file maps the database to a folder: use the current [`docker-compose.yml`](../docker-compose.yml), which keeps it in a Docker volume.
- **The database is not healthy after moving to 11.4.** The health check still calls `mysqladmin`, which 11.4 does not have: make all three changes in [step 3](#moving-an-existing-install-to-mariadb-114), then `docker compose up -d`. Do not go back to 10.3: once 11.4 has started, 10.3 refuses the files (`Unsupported redo log format`). Your data is safe and the upgrade runs when the edit is complete.
- **11.4 stops with `Upgrade after a crash is not supported`.** 10.3 was not stopped cleanly, for example by a power cut. Put `image: mariadb:10.3` and `"mysqladmin"` back, run `docker compose up -d`, then `docker compose stop`, and make the three changes again. Nothing is lost.
- **"no matching manifest" or "exec format error".** The computer is 32-bit, or runs a 32-bit system on a 64-bit board. Tributary needs a 64-bit system.
