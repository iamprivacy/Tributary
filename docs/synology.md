# Install Tributary on a Synology NAS

A step-by-step guide for Synology's Container Manager. You don't need to know Docker: you make a few folders, paste one file, change four lines and click **Done**. It takes about ten minutes. Tributary runs as two containers, Tributary itself and its database, in one project.

> **Experimental: not ready for general use.** This is an early test build, published so it can be tested. Please don't install it yet unless you are helping to test it. Expect bugs and changes that break things between versions, and keep your own backups of anything it touches.

## Before you start

- A Synology NAS that can run Container Manager, on **DSM 7.2** or newer.
- **Container Manager** installed from **Package Center**. Installing it adds a shared folder called `docker`.
- You are signed in to DSM with your own administrator account.

## Step 1: Make the folders

Open **File Station** and create these folders. Make them yourself, signed in as your own account: Tributary runs as the account that owns the videos folder, so its files belong to you.

1. In the `docker` shared folder, create a folder named `tributary`. This is the project's folder.
2. Inside `tributary`, create a folder named `data`, and inside `data` three folders named `config`, `jobs` and `images`, all lowercase. Tributary keeps its settings here. Container Manager does not create missing folders: if one is missing, the start fails with "Bind mount failed: ... does not exist". The database keeps its files in a Docker volume, so it needs no folder.
3. In the shared folder where you keep videos, create a folder named `Tributary`. The videos go here. This guide uses a shared folder called `Media`, so the folder is `Media/Tributary`. Shared folder names are case-sensitive. Always use a folder inside the shared folder, never the shared folder itself: Tributary makes everything in its videos folder belong to one account.

You need the full path of the videos folder in step 4. Right-click the folder, choose **Properties**, and read **Location**. It looks like `/volume1/Media/Tributary`.

## Step 2: Copy the compose file

Open [`docker-compose.nas.yml`](../docker-compose.nas.yml) and click the **Copy raw file** button at the top right of the file (two overlapping squares).

## Step 3: Create the project

1. Open **Container Manager** and go to **Project**.
2. Click **Create**.
3. **Project Name**: type `tributary`.
4. **Path**: click **Set Path** and pick the `docker/tributary` folder from step 1.
5. **Source**: choose **Create docker-compose.yml**.
6. Click in the big text box and paste (Ctrl+V, or Cmd+V on a Mac).

Don't click **Next** yet.

## Step 4: Change four lines

The lines to change are at the top of what you pasted, each marked `CHANGE`. Replace only the part after the `=` (or, for the folder, the part before the `:`), and keep the spaces at the start of each line exactly as they are.

| Line | Change it to |
|------|--------------|
| `- AUTH_PRESET_USERNAME=admin` | The name you want to sign in with (1 to 32 characters) |
| `- AUTH_PRESET_PASSWORD=change-this-password` | A password of your own, 8 to 64 characters |
| `- TZ=America/New_York` | Your time zone, such as `Europe/London` ([list of time zones](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones)) |
| `- /volume1/Media/Tributary:/usr/src/app/data` | The **Location** from step 1, followed by `:/usr/src/app/data` |

For the name and password, use letters, numbers, `-` and `_` only. The characters `$`, `#`, `:`, quotes and spaces have a meaning in this file and will break it.

Tributary refuses the password `change-this-password`. If you leave it, the log says "The password is still the placeholder. Change AUTH_PRESET_PASSWORD in the compose file, then start Tributary again.", and the sign-in page shows Tributary's first-time setup screen instead of the password form. A name or password outside the lengths above is ignored, with a warning in the log.

The two `AUTH_PRESET` lines set the sign-in **every time Tributary starts**. To change the password later, change it on that line. If you would rather manage the name and password in the web interface, remove both lines after the first start: the sign-in stays saved in `data/config`, and **Settings** can change it.

The database values lower in the file need no change. The database cannot be reached from outside this project.

## Step 5: Finish

1. Click **Next**.
2. The next page offers a web portal through Web Station. Leave it off and click **Next**.
3. On the summary page, keep the box that starts the project ticked and click **Done**.

Container Manager now downloads Tributary and the database, which takes a few minutes. When the log window finishes, close it. The project `tributary` shows a green **Running** status. Under **Container** you will see two containers, `tributary` and `tributary-db`, both **healthy** after a minute or so. On the very first start Tributary may restart once while the database sets itself up. That is normal.

## Step 6: Sign in

In your browser, open `http://<your NAS address>:5050`, for example `http://192.168.1.20:5050`. It is the address you use for DSM, with `5050` at the end instead of `5000` or `5001`: those two are DSM's own.

Sign in with the name and password from step 4, then add your first channel on the **Channels & Playlists** page.

## Step 7: Show the videos in Plex (optional)

In Plex, add a library of the type **TV Shows** and point it at the videos folder from step 1. Each channel appears as a show, each year as a season and each video as an episode. Jellyfin, Emby and Kodi read the same folder.

## Opening Tributary to the internet (optional)

Tributary can delete your downloads, so anyone who signs in can too. To reach it from outside your home:

1. **Use DSM's reverse proxy with HTTPS.** Get a certificate under **Control Panel > Security > Certificate** (Let's Encrypt, for your own domain or a Synology DDNS name). Then in **Control Panel > Login Portal > Advanced > Reverse Proxy**, click **Create**: source HTTPS, your hostname, port 443; destination HTTP, `localhost`, port 5050. On your router, forward only port 443 to the NAS. Never forward 5050: that is plain http, and passwords would cross the internet readable.
2. **Tell Tributary about the proxy.** Under *Changing a setting later*, remove the `# ` from `TRUST_PROXY=1`. Without it, every visitor looks like the proxy: a stranger's five wrong passwords lock you out of signing in too.
3. **Use a long random password**, or sign in with Pocket ID: remove the `# ` from `PUBLIC_URL` and the three `OIDC_` lines, fill them in (`PUBLIC_URL` is the address you open Tributary at, such as `https://tributary.example.com`), and once the button works add `LOCAL_LOGIN=false`. See [Sign-in with Pocket ID](../README.md#sign-in-with-pocket-id) in the README.
4. **Optional:** so nothing else on your network reaches plain http, change `- "5050:3011"` to `- "127.0.0.1:5050:3011"`. Tributary then opens only through the proxy, also at home.

Over HTTPS Tributary tells browsers to keep using HTTPS for a year (HSTS). The reverse proxy rule must pass the visitor's address on. Edit the rule and, under **Custom Header**, first choose **Create > WebSocket** (without it, live download progress will not show), then add `X-Forwarded-For` with the value `$proxy_add_x_forwarded_for` and `X-Forwarded-Proto` with `$scheme`.

**A two-minute check** once it is running, as in [Opening Tributary to the internet](install.md#opening-tributary-to-the-internet): from a phone off Wi-Fi, five wrong passwords lock that phone for 15 minutes while signing in from home still works; and the response headers show `Strict-Transport-Security` and `Content-Security-Policy` (in a browser's developer tools, **Network** tab, click the first request). The log is under **Container Manager > Container > tributary > Log**.

## Updating

If [Watchtower](https://github.com/nicholas-fedor/watchtower) runs on your NAS with `WATCHTOWER_LABEL_ENABLE=true`, there is nothing to do: the compose file already marks Tributary for it, and new versions install themselves. Downloads that were running carry on after the restart.

To update by hand:

1. Open **Container Manager > Project**, select `tributary`, and choose **Action > Stop**.
2. Choose **Action > Build**, then **Action > Start**. The compose file's `pull_policy: always` line makes Build download the newest image first. In **Image**, the `ghcr.io/iamprivacy/tributary` entry then shows today's date.

If the image does not change (a project made from an older compose file has no `pull_policy` line), add `pull_policy: always` under the `image:` line in **YAML Configuration**, or choose **Action > Clean**, delete `ghcr.io/iamprivacy/tributary` under **Image** (leave `mariadb`), and build again.

Your videos and settings live in the folders from step 1, and the database in its Docker volume. None of them is touched.

An update changes only the Tributary image. If your project was made before December 2026, its database still runs MariaDB 10.3: move it to 11.4 once, as below.

## Moving an existing install to MariaDB 11.4

Check first: in **YAML Configuration**, the `tributary-db:` block says `image: mariadb:10.3`. If it already says `mariadb:11.4`, there is nothing to do. The upgrade cannot be undone, so save the database first.

1. **Save a dump.** Over SSH, with the root password as in [Backing up](#backing-up). The 10.3 database has `mysqldump`, not `mariadb-dump`:

   ```bash
   sudo docker exec tributary-db mysqldump -u root -p<the root password> tributary > /volume1/docker/tributary/data/tributary-10.3.sql
   ```

   Then check it. This must print a line starting with `-- Dump completed`; anything else means there is no backup, so do not go on:

   ```bash
   tail -n 1 /volume1/docker/tributary/data/tributary-10.3.sql
   ```

2. **Stop the project:** **Container Manager > Project**, select `tributary`, **Action > Stop**. Let it stop on its own; do not force it.
3. **Change three lines together** in **YAML Configuration**, all in the `tributary-db:` block:
   - `image: mariadb:10.3` becomes `image: mariadb:11.4`;
   - under `environment:`, add the line `- MARIADB_AUTO_UPGRADE=1`, lined up with the other `- MYSQL_...` lines;
   - in the `test:` line under `healthcheck:`, `"mysqladmin"` becomes `"mariadb-admin"`.

   You may also remove `, '--innodb-large-prefix=ON'` from the end of the `command:` line; 11.4 only prints a warning about it. Save, keeping the project name `tributary`: a project with a new name starts with an empty database.
4. **Build and start:** **Action > Build**, then **Action > Start**. In **Container > tributary-db > Log**, look for `Finished mariadb-upgrade`. Tributary opens as before, with your channels and history.

Keep `tributary-10.3.sql` until you are sure all is well. It loads into 11.4 with the restore line in [Backing up](#backing-up); a dump made after the upgrade does not load into 10.3.

## Changing a setting later

Open **Container Manager > Project**, click `tributary`, and go to **YAML Configuration**. Edit the line and save; Container Manager offers to build and start the project again with the new setting.

The lower part of the file lists optional settings, such as the proxy and Pocket ID lines above. To use one, remove the `# ` in front of its line and fill in your value. The [README](../README.md) lists them; most Tributary settings are in the web interface under **Settings**.

## Hardware encoding (optional)

Synology models whose Intel Celeron processor has built-in graphics, such as the J4125 in the DS920+ and DS224+, can encode exact-cut clips on the graphics chip. Under **Changing a setting later**, remove the `# ` from the two `devices:` lines, then turn on **Hardware encoding for exact cuts** in Settings > Core. Models with a Xeon, AMD Ryzen or Atom processor have no graphics chip for it. A model that has one shows `/dev/dri` over SSH (`ls /dev/dri`). It is experimental: see [Hardware Encoding](../README.md#hardware-encoding) in the README.

## Backing up

Tributary's settings are in `docker/tributary/data`. Its database, with your channels and history, is in a Docker volume that File Station can't see, so save it as a file first. Sign in over SSH and run this, with the value of `MYSQL_ROOT_PASSWORD` from the compose file in place of `<the root password>` (`tributary-root-internal` unless you changed it). It works while Tributary runs and puts the dump in the `data` folder:

```bash
sudo docker exec tributary-db mariadb-dump -u root -p<the root password> tributary > /volume1/docker/tributary/data/tributary.sql
```

Then back up `docker/tributary/data`, with Hyper Backup or in File Station, along with your videos folder.

To restore it, run the same line with `mariadb` in place of `mariadb-dump`, `docker exec -i` in place of `docker exec`, and `<` in place of `>`:

```bash
sudo docker exec -i tributary-db mariadb -u root -p<the root password> tributary < /volume1/docker/tributary/data/tributary.sql
```

The dump holds the database only: keep `data/config` too, for the sign-in and your settings.

On a database still on MariaDB 10.3 (see [Moving an existing install to MariaDB 11.4](#moving-an-existing-install-to-mariadb-114)), the programs are called `mysqldump` and `mysql`. With the other names the line fails and still leaves a small `tributary.sql` holding only an error: a good dump ends with a line starting `-- Dump completed`.

## If something goes wrong

- **The project fails to build.** A folder from step 1 is missing or its path in the fourth line is wrong, or another container already uses port 5050. For the port, change the first `5050` in the line `- "5050:3011"` to another number, such as `5055`, and use that number in the address.
- **"The password is still the placeholder".** Change the `AUTH_PRESET_PASSWORD` line as described under *Changing a setting later*.
- **Sign-in is refused although the password is right.** The password probably contains one of the characters listed in step 4. Pick one without them.
- **Downloads fail with a permission error.** Open **Container Manager > Container > tributary > Log** and look for the line `Running as uid ...`. It should end with `(the owner of /usr/src/app/data)`. If the videos folder was made by another account, either make a new folder with your own account, or set `PUID` and `PGID` in the optional part of the file. A line starting `Warning: could not change the owner` means some files could not be handed over: check who owns them.
- **The log says `uid ... cannot write to ..., so Tributary runs as root`.** Folders made in File Station carry Synology's own access rules, which can refuse your account inside a container even though it owns the folder. Tributary then runs as root, as Youtarr does, and works normally. Older versions stopped instead with `EACCES: permission denied, open '/app/config/config.json'`: update the image.
- **The database is not healthy.** Open **Container Manager > Container > tributary-db > Log**. "Permission denied" on `/var/lib/mysql` means the compose file maps the database to a shared folder: use the current [`docker-compose.nas.yml`](../docker-compose.nas.yml), which keeps it in a Docker volume.
- **The database is not healthy after moving to 11.4.** The health check still calls `mysqladmin`, which 11.4 does not have: make all three changes in [step 3](#moving-an-existing-install-to-mariadb-114), then build and start. Do not go back to 10.3: once 11.4 has started, 10.3 refuses the files (`Unsupported redo log format`). Your data is safe and the upgrade runs when the edit is complete.
- **11.4 stops with `Upgrade after a crash is not supported`.** 10.3 was not stopped cleanly, for example by a power cut. Put `image: mariadb:10.3` and `"mysqladmin"` back, start the project, stop it with **Action > Stop**, then make the three changes again. Nothing is lost.
- **The page doesn't open.** Check that the project shows **Running**, and that you used `http://`, not `https://`.
