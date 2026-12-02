#!/bin/sh
# Tributary: run as the user the videos belong to, then hand over to
# Youtarr's start script, which waits for the database and starts node.
#
# The image starts as root so it can pick the user: on a NAS the mounted
# folders belong to the owner's account (Synology: uid 1026 and up, group
# 100), not to the image's user node (1000). Without PUID it runs as the
# owner of the videos folder, so nobody has to look their user id up; PUID
# and PGID choose another. Run with "user:" in compose instead and this
# step is skipped.
set -e

NEXT="${TRIBUTARY_NEXT:-/usr/local/bin/docker-entrypoint-simple.sh}"

# TRIBUTARY_USER_SET marks the second pass, so PUID=0 doesn't loop forever
if [ "$(id -u)" = "0" ] && [ -z "$TRIBUTARY_USER_SET" ]; then
    LIBRARY="${DATA_PATH:-/usr/src/app/data}"
    # No PUID: the owner of the videos folder, or of /app/config when that
    # folder is missing or root's (Docker makes a missing folder as root).
    # A group is taken from the same folder unless PGID names one
    OWNER_OF=""
    if [ -z "$PUID" ]; then
        for folder in "$LIBRARY" /app/config; do
            owner="$(stat -c %u "$folder" 2>/dev/null || true)"
            if [ -n "$owner" ] && [ "$owner" != "0" ]; then
                PUID="$owner"
                group="$(stat -c %g "$folder" 2>/dev/null || true)"
                if [ -z "$PGID" ] && [ -n "$group" ] && [ "$group" != "0" ]; then
                    PGID="$group"
                fi
                OWNER_OF=" (the owner of $folder)"
                break
            fi
        done
    fi
    PUID="${PUID:-1000}"
    PGID="${PGID:-1000}"
    if [ "$(id -g node)" != "$PGID" ]; then
        groupmod -o -g "$PGID" node
    fi
    if [ "$(id -u node)" != "$PUID" ]; then
        usermod -o -u "$PUID" node
    fi
    # Settings, jobs and thumbnails must be writable. Only files with
    # another owner are changed, on one filesystem, and a file that can't
    # be changed (a read-only cookie file, root-squashed NFS) is reported
    # rather than stopping the start
    find /app/config /app/jobs /app/server/images /home/node -xdev \! -user "$PUID" -exec chown node:node {} + \
        || echo "Warning: could not change the owner of some files in /app/config, /app/jobs or /app/server/images"
    # The library is handed over as a whole only when its owner changes
    # (the first start, or a new PUID): a large one takes a while. The top
    # folder goes first and alone: on a share whose owner is fixed by the
    # mount (CIFS with a uid option, root-squashed NFS) it never changes,
    # and without this check every start would walk the whole share
    if [ -d "$LIBRARY" ] && [ "$(stat -c %u "$LIBRARY")" != "$PUID" ]; then
        chown node:node "$LIBRARY" 2>/dev/null || true
        if [ "$(stat -c %u "$LIBRARY")" = "$PUID" ]; then
            echo "Making $LIBRARY belong to uid $PUID"
            chown -R node:node "$LIBRARY" \
                || echo "Warning: could not change the owner of some files in $LIBRARY"
        else
            echo "Warning: the owner of $LIBRARY cannot be changed (the mount fixes it); its files are left as they are"
        fi
    fi
    # A graphics chip passed in for hardware encoding (/dev/dri) belongs to
    # the host's video or render group, which the container doesn't know:
    # join that group by its number, since setpriv only keeps groups named
    # in /etc/group (TRIBUTARY_DRI_DIR lets the tests point elsewhere)
    for device in "${TRIBUTARY_DRI_DIR:-/dev/dri}"/renderD*; do
        [ -e "$device" ] || continue
        gid="$(stat -c %g "$device" 2>/dev/null || true)"
        if [ -z "$gid" ] || [ "$gid" = "0" ] || [ "$gid" = "$PGID" ]; then
            continue
        fi
        name="$(getent group "$gid" | cut -d: -f1)"
        if [ -z "$name" ]; then
            name="render$gid"
            groupadd -g "$gid" "$name"
        fi
        usermod -aG "$name" node
        echo "Joining group $gid, which owns $device"
    done
    # Owning a folder is not always enough: on Synology a folder made in File
    # Station has its own access rules, which can refuse the owner inside a
    # container. Rather than crash on the first write, run as root, as
    # Youtarr does by default
    if [ "$PUID" != "0" ]; then
        for folder in /app/config /app/jobs /app/server/images "$LIBRARY"; do
            [ -d "$folder" ] || continue
            probe="$folder/.tributary-write-test"
            if setpriv --reuid="$PUID" --regid="$PGID" --init-groups touch "$probe" 2>/dev/null; then
                rm -f "$probe"
            else
                echo "Warning: uid $PUID cannot write to $folder, so Tributary runs as root. To run as your own account, give it write access to that folder or set PUID and PGID to an account that has it"
                PUID=0
                PGID=0
                OWNER_OF=""
                break
            fi
        done
    fi
    echo "Running as uid $PUID, gid $PGID$OWNER_OF"
    export HOME=/home/node TRIBUTARY_USER_SET=1
    exec setpriv --reuid="$PUID" --regid="$PGID" --init-groups "$NEXT" "$@"
fi

exec "$NEXT" "$@"
