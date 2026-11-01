"""Capture the standalone canvas control through the pinned browser CLI.

Run modes sequentially, alternating order across fresh sessions. Trace export
uses the lossless standard path; screenshots are outside the marked interval.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
parser.add_argument('--session', required=True)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--mode', choices=['2d', 'gl-direct', 'gl-copy'], required=True)
parser.add_argument('--preserve', choices=['0', '1'], default='1')
args = parser.parse_args()
base = ['bunx', 'agent-browser', '--session', args.session]


def browser(*command):
    result = subprocess.run(base + list(command), capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


args.output.parent.mkdir(parents=True, exist_ok=True)
load_before = os.getloadavg()
try:
    browser('--headed', '--args', '--force-device-scale-factor=2,--use-angle=metal', 'open',
            f'http://localhost:{args.port}/scripts/renderer/presentation-control.html'
            f'?mode={args.mode}&preserve={args.preserve}&user=Perf&saver=0&welcome=0')
    browser('set', 'viewport', '1440', '900', '2')
    browser('wait', '--fn', '!!globalThis.capturePresentation')
    browser('wait', '2000')
    browser('trace', 'start')
    capture = json.loads(browser('eval', 'capturePresentation({frames:120,warmup:30})'))
    capture['hostLoad'] = {'before': load_before, 'after': os.getloadavg()}
    capture['protocol'] = 'headed-metal-dpr2-presentation-control-v1'
    args.output.with_suffix('.json').write_text(json.dumps(capture, indent=2) + '\n')
    browser('trace', 'stop', str(args.output) + '-trace.json')
    browser('screenshot', str(args.output) + '.png')
    args.output.with_suffix('.console.json').write_text(browser('console', '--json'))
    print(json.dumps({'output': str(args.output), 'mode': capture['mode'],
                      'dimensions': capture['dimensions'], 'context': capture['context'],
                      'renderer': capture['renderer']}), flush=True)
finally:
    browser('close')
