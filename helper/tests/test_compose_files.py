"""The two install compose files: app and database, CHANGE lines on top,
capabilities dropped, the database not published."""
import os

import pytest
import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CAPS = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID']


def load(name):
    with open(os.path.join(ROOT, name)) as f:
        return yaml.safe_load(f)


@pytest.mark.parametrize('name', ['docker-compose.yml', 'docker-compose.nas.yml'])
def test_compose_file(name):
    compose = load(name)
    services = compose['services']
    assert list(services) == ['tributary', 'tributary-db']
    app, db = services['tributary'], services['tributary-db']
    assert app['environment'][:3] == [
        'AUTH_PRESET_USERNAME=admin',
        'AUTH_PRESET_PASSWORD=change-this-password',
        'TZ=America/New_York',
    ]
    for service in (app, db):
        assert service['cap_drop'] == ['ALL']
        assert service['cap_add'] == CAPS
        assert service['security_opt'] == ['no-new-privileges:true']
    assert 'ports' not in db
    assert app['ports'] == ['5050:3011']
    assert app['depends_on'] == {'tributary-db': {'condition': 'service_healthy'}}
    # A named Docker volume, so the database's own user can always write it (bind mounts broke on some hosts)
    assert db['volumes'] == ['tributary-db:/var/lib/mysql']
    assert 'tributary-db' in compose['volumes']
    # The app and the database agree on the credentials
    app_env = dict(line.split('=', 1) for line in app['environment'])
    db_env = dict(line.split('=', 1) for line in db['environment'])
    assert app_env['DB_HOST'] == 'tributary-db'
    assert (app_env['DB_USER'], app_env['DB_PASSWORD'], app_env['DB_NAME']) == (
        db_env['MYSQL_USER'], db_env['MYSQL_PASSWORD'], db_env['MYSQL_DATABASE'])
    assert app['volumes'][0].endswith(':/usr/src/app/data')


def test_the_nas_file_puts_the_videos_on_a_volume():
    assert load('docker-compose.nas.yml')['services']['tributary']['volumes'][0].startswith('/volume1/')


def test_the_nas_file_fetches_the_newest_image_on_every_build():
    assert load('docker-compose.nas.yml')['services']['tributary']['pull_policy'] == 'always'
