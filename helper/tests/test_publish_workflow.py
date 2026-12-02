"""The release workflow: public repository only, and the web client is built
before the image, since Youtarr's Dockerfile copies client/build."""
import os

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def test_publish_builds_the_client_before_the_image():
    with open(os.path.join(ROOT, '.github', 'workflows', 'publish-image.yml')) as f:
        job = yaml.safe_load(f)['jobs']['publish']
    assert job['if'] == "github.repository == 'iamprivacy/tributary'"
    steps = job['steps']
    client = next(i for i, s in enumerate(steps) if 'vite build' in s.get('run', ''))
    image = next(i for i, s in enumerate(steps) if s.get('uses', '').startswith('docker/build-push-action@'))
    assert steps[client]['working-directory'] == 'client'
    assert client < image
