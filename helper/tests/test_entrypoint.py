"""The container's start script picks the user to run as: PUID and PGID when
given, else the owner of the videos folder."""
import os
import stat
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPT = os.path.join(ROOT, 'scripts', 'docker-entrypoint.sh')


def run_entrypoint(tmp_path, owners, groups='', uid='0', **settings):
    """Run scripts/docker-entrypoint.sh as a pretend root (or as uid). owners
    maps a folder to the 'uid gid' a fake stat reports for it; the result
    carries what setpriv was asked for. groups is the /etc/group a fake
    getent reads; groupadd and usermod write what they were asked to the
    output."""
    bin_dir = tmp_path / 'bin'
    bin_dir.mkdir()
    setpriv_log = tmp_path / 'setpriv.log'
    cases = ' '.join(f'"{folder}") set -- {owner};;' for folder, owner in owners.items())
    fakes = {
        'id': f'case "$*" in "-u") echo {uid};; "-g node") echo 1000;; "-u node") echo 1000;; esac',
        'groupmod': 'exit 0', 'find': 'exit 0', 'chown': 'exit 0',
        'usermod': 'case "$1" in -aG) echo "usermod $*";; esac',
        'groupadd': 'echo "groupadd $*"',
        'getent': f'printf "%s" "{groups}" | grep "^[^:]*:[^:]*:$2:"',
        # the write test touches FOLDER/.tributary-write-test; it fails in UNWRITABLE
        'setpriv': 'case "$*" in *.tributary-write-test*) '
                   '[ -n "$UNWRITABLE" ] && case "$*" in *"$UNWRITABLE/"*) exit 1;; esac; exit 0;; esac; '
                   f'echo "$@" > "{setpriv_log}"',
        # stat -c %u|%g FOLDER
        'stat': f'want="$2"; case "$3" in {cases} *) exit 1;; esac; '
                'case "$want" in %u) echo "$1";; %g) echo "$2";; esac',
    }
    for name, body in fakes.items():
        path = bin_dir / name
        path.write_text('#!/bin/sh\n' + body + '\n')
        path.chmod(path.stat().st_mode | stat.S_IEXEC)
    env = dict(os.environ, PATH=f'{bin_dir}:{os.environ["PATH"]}', **settings)
    for name in ('TRIBUTARY_USER_SET', 'PUID', 'PGID', 'TRIBUTARY_NEXT', 'DATA_PATH'):
        if name not in settings:
            env.pop(name, None)
    result = subprocess.run(['sh', SCRIPT], env=env, capture_output=True, text=True,
                            cwd=str(tmp_path))
    assert result.returncode == 0, result.stderr
    return result.stdout, setpriv_log.read_text() if setpriv_log.exists() else ''


@pytest.fixture
def library(tmp_path):
    folder = tmp_path / 'library'
    folder.mkdir()
    return str(folder)


def test_without_puid_it_runs_as_the_owner_of_the_videos_folder(tmp_path, library):
    out, setpriv = run_entrypoint(tmp_path, {library: '1026 100'}, DATA_PATH=library)
    assert f'Running as uid 1026, gid 100 (the owner of {library})' in out
    assert '--reuid=1026 --regid=100 --init-groups /usr/local/bin/docker-entrypoint-simple.sh' in setpriv
    # Its own folder is not handed over again
    assert 'Making' not in out and 'Warning' not in out


def test_a_folder_its_owner_cannot_write_to_makes_it_run_as_root(tmp_path, library):
    """A Synology folder made in File Station can refuse its own owner."""
    out, setpriv = run_entrypoint(tmp_path, {library: '1026 100'}, DATA_PATH=library,
                                  UNWRITABLE=library)
    assert f'Warning: uid 1026 cannot write to {library}, so Tributary runs as root' in out
    assert 'Running as uid 0, gid 0\n' in out
    assert '--reuid=0 --regid=0 --init-groups' in setpriv
    # Nothing is handed over to root
    assert 'Making' not in out


def test_a_videos_folder_owned_by_root_falls_back_to_1000(tmp_path, library):
    """Docker makes a missing bind-mount folder as root: that says nothing
    about who the files should belong to."""
    out, setpriv = run_entrypoint(tmp_path, {library: '0 0', '/app/config': '0 0'},
                                  DATA_PATH=library)
    assert 'Running as uid 1000, gid 1000\n' in out
    assert '--reuid=1000 --regid=1000' in setpriv


def test_a_videos_folder_owned_by_root_takes_the_owner_of_app_config(tmp_path, library):
    """The data folder next to the compose file was made by the same person."""
    out, setpriv = run_entrypoint(tmp_path, {library: '0 0', '/app/config': '1026 100'},
                                  DATA_PATH=library)
    assert 'Running as uid 1026, gid 100 (the owner of /app/config)' in out
    assert '--reuid=1026 --regid=100' in setpriv


def test_a_root_group_on_the_folder_is_not_taken(tmp_path, library):
    out, _ = run_entrypoint(tmp_path, {library: '1026 0'}, DATA_PATH=library)
    assert 'Running as uid 1026, gid 1000 ' in out


def test_puid_and_pgid_win_over_the_folder(tmp_path, library):
    out, setpriv = run_entrypoint(tmp_path, {library: '1026 100'}, DATA_PATH=library,
                                  PUID='1030', PGID='101')
    assert 'Running as uid 1030, gid 101\n' in out
    assert '--reuid=1030 --regid=101' in setpriv


def test_pgid_alone_keeps_the_folders_owner(tmp_path, library):
    out, _ = run_entrypoint(tmp_path, {library: '1026 100'}, DATA_PATH=library, PGID='65536')
    assert 'Running as uid 1026, gid 65536 ' in out


@pytest.fixture
def dri(tmp_path):
    """A pretend /dev/dri with one render node."""
    folder = tmp_path / 'dri'
    folder.mkdir()
    (folder / 'renderD128').write_text('')
    return str(folder)


def test_it_joins_the_group_of_a_graphics_device_the_container_does_not_know(tmp_path, library, dri):
    node = f'{dri}/renderD128'
    out, _ = run_entrypoint(tmp_path, {library: '1026 100', node: '0 993'}, DATA_PATH=library,
                            TRIBUTARY_DRI_DIR=dri)
    assert 'groupadd -g 993 render993' in out
    assert 'usermod -aG render993 node' in out
    assert f'Joining group 993, which owns {node}' in out


def test_it_joins_a_known_group_of_a_graphics_device_by_its_name(tmp_path, library, dri):
    node = f'{dri}/renderD128'
    out, _ = run_entrypoint(tmp_path, {library: '1026 100', node: '0 44'}, groups='video:x:44:\n',
                            DATA_PATH=library, TRIBUTARY_DRI_DIR=dri)
    assert 'groupadd' not in out
    assert 'usermod -aG video node' in out


@pytest.mark.parametrize('gid', ['0', '100'])
def test_a_graphics_device_of_root_or_of_its_own_group_needs_no_group(tmp_path, library, dri, gid):
    node = f'{dri}/renderD128'
    out, _ = run_entrypoint(tmp_path, {library: '1026 100', node: f'0 {gid}'}, DATA_PATH=library,
                            TRIBUTARY_DRI_DIR=dri)
    assert 'usermod -aG' not in out and 'Joining' not in out


def test_without_a_graphics_device_no_group_is_joined(tmp_path, library):
    out, _ = run_entrypoint(tmp_path, {library: '1026 100'}, DATA_PATH=library,
                            TRIBUTARY_DRI_DIR=str(tmp_path / 'none'))
    assert 'usermod -aG' not in out and 'Joining' not in out


def test_not_root_it_starts_the_next_script_directly(tmp_path, library):
    """With "user:" in compose the container already runs as that user."""
    marker = tmp_path / 'next.log'
    nxt = tmp_path / 'next.sh'
    nxt.write_text(f'#!/bin/sh\necho "next $*" > "{marker}"\n')
    nxt.chmod(nxt.stat().st_mode | stat.S_IEXEC)
    out, setpriv = run_entrypoint(tmp_path, {library: '1026 100'}, uid='1026', DATA_PATH=library,
                                  TRIBUTARY_NEXT=str(nxt))
    assert marker.read_text() == 'next \n'
    assert setpriv == '' and 'Running as' not in out
