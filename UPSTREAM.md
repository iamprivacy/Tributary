# Upstream

This tree is Tributary on top of Youtarr by Christopher G Dial, used under the
ISC license (see LICENSE.md).

- Based on release: v1.97.2
- Source: https://github.com/DialmasterOrg/Youtarr/tree/v1.97.2
- Vendor branch: `vendor/youtarr` (the release exactly as imported, tagged
  `tributary-vendor-app-youtarr-<tag>`)

## What the import changes

- Left out: upstream's tool config and instructions file, its CI workflows, its
  rules-lint script and the package script that calls it, and Youtarr's logos
  and favicon (the client imports `src/Youtarr_text.png`, so Tributary's own
  logo files must be added at those paths).
- Kept: all tests, server, client, migrations, scripts, Docker files, docs, and
  upstream's npm settings files untouched.
- Em dashes are replaced with colons, commas or hyphens.
- The display name Youtarr becomes Tributary in text people read. It stays in
  URLs, file and folder names, `YOUTARR_*` variables, database, volume and image
  names, the licence, the changelog, `website/`, and a few markers and
  identifiers an install depends on.

## Updating to a newer Youtarr release

    scripts/import-upstream.sh vX.Y.Z
    git merge vendor/youtarr

The script rebuilds the whole tree on `vendor/youtarr` in a temporary worktree
and tags the commit. Importing the same release again after a rule fix makes a
new commit tagged with an `-r2`, `-r3` suffix. Conflicts only appear where
Tributary changed the same lines.

## Compose files

`docker-compose.yml` and `docker-compose.nas.yml` are Tributary's install files
(any Docker host, and Synology). `docker-compose.dev.yml`,
`docker-compose.arm.yml`, `docker-compose.external-db.yml`,
`docker-compose.gluetun.yml`, `start.sh`, `stop.sh` and
`start-with-external-db.sh` are Youtarr's developer stack, kept unchanged for
merges; they pair with Youtarr's original `docker-compose.yml`
(`git show vendor/youtarr:docker-compose.yml`). Youtarr's `scripts/backup.sh` and
`scripts/restore.sh` also look for that file's `youtarr-db` service.
