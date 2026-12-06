"""Hardware encoding for exact-cut clips: H.264 on the graphics chip through
VA-API, which is how ffmpeg reaches Intel Quick Sync on Linux.

Only an exact cut re-encodes video (clipcut.py); everything else is a copy. With
--hardware and a render device passed to the container (/dev/dri), an exact cut is
encoded on the chip, and falls back to the CPU (libx264) whenever that fails.

Whether the chip encodes is found out with a short test encode. Some chips
encode only in low-power mode (VDEnc), or only in the other one, so both are
tried. Imports only its siblings by path, nothing from the helper package.
"""
import glob
import os
import subprocess
from typing import Optional

DEVICE_ENV = 'VAAPI_DEVICE'
ENCODER = 'h264_vaapi'
# Constant quantiser: about what libx264's crf 20 looks like
QP = '22'
# Both modes may be tried: the two together stay inside the health page's 30 s for the whole helper
PROBE_TIMEOUT_SECONDS = 10


def render_device() -> Optional[str]:
    """The render node to encode on: VAAPI_DEVICE, or the first one there is."""
    chosen = os.environ.get(DEVICE_ENV, '').strip()
    if chosen:
        return chosen
    nodes = sorted(glob.glob('/dev/dri/renderD*'))
    return nodes[0] if nodes else None


def _device_problem(device: Optional[str]) -> Optional[str]:
    if not device:
        return 'No graphics device: pass /dev/dri to the container'
    if not os.path.exists(device):
        return f'{device} is not in the container'
    if not os.access(device, os.R_OK | os.W_OK):
        return (f'Tributary may not use {device}: its group is not one Tributary runs with. '
                'Restart the container so the start script can join it, or set PGID to that group')
    return None


def _video_args(device: str, low_power: bool, height: Optional[int] = None) -> tuple[list, list]:
    """(the options before the input, the video options) for an encode; height scales it down first."""
    before = ['-vaapi_device', device]
    scale = f'scale=-2:{height},' if height else ''
    video = ['-map', '0:v?', '-vf', f'{scale}format=nv12,hwupload', '-c:v', ENCODER, '-qp', QP]
    if low_power:
        video += ['-low_power', '1']
    return before, video


def _test_encode(device: str, low_power: bool) -> Optional[str]:
    """A second of test video encoded on the device; the error, or None."""
    before, video = _video_args(device, low_power)
    command = ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error', *before,
               '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=25', '-t', '1',
               *video, '-f', 'null', '-']
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=PROBE_TIMEOUT_SECONDS)
    except (OSError, subprocess.TimeoutExpired) as e:
        return str(e)
    if result.returncode == 0:
        return None
    return (result.stderr or '').strip()[-300:] or f'ffmpeg exited with {result.returncode}'


def _probe(device: str) -> tuple:
    """(device, low_power or None when it can't encode, the problem)."""
    errors = []
    for low_power in (False, True):
        error = _test_encode(device, low_power)
        if error is None:
            return device, low_power, None
        errors.append(error)
    return device, None, f'The test encode failed: {errors[-1]}'


def status(enabled: bool) -> dict:
    """{'enabled', 'device', 'working', 'low_power', 'problem'}; enabled is the --hardware flag."""
    device = render_device()
    result = {'enabled': enabled, 'device': device, 'working': False, 'low_power': False, 'problem': None}
    if not enabled:
        return result
    problem = _device_problem(device)
    if problem:
        result['problem'] = problem
        return result
    # shortcut: the probe runs once per exact cut because each cut is its own process,
    # upgrade with a cached hw-status command when exact cuts are frequent
    _, low_power, problem = _probe(device)
    result.update(working=low_power is not None, low_power=bool(low_power), problem=problem)
    return result


def encode_plan(enabled: bool, height: Optional[int] = None) -> tuple[Optional[tuple[list, list]], Optional[str]]:
    """(the hardware encode args or None for the CPU, why it is the CPU when hardware was asked for)."""
    state = status(enabled)
    if not state['enabled']:
        return None, None
    if not state['working']:
        return None, state['problem'] or 'The graphics chip is not working'
    return _video_args(state['device'], state['low_power'], height), None


def encode_args(enabled: bool) -> Optional[tuple[list, list]]:
    """(options before the input, video options) for a hardware encode, or None for the CPU."""
    return encode_plan(enabled)[0]


def describe(enabled: bool) -> dict:
    """The row for the health page: {'name', 'version', 'problem'}."""
    state = status(enabled)
    if not state['enabled']:
        version, problem = 'Off', None
    elif state['working']:
        version = f"{ENCODER}{' (low power)' if state['low_power'] else ''} on {state['device']}"
        problem = None
    else:
        version, problem = 'Not working', state['problem']
    return {'name': 'Hardware encoding', 'version': version, 'problem': problem}
