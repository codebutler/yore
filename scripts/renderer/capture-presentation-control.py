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
parser.add_argument('--headless', action='store_true')
parser.add_argument('--wheel', action='store_true',
                    help='Passive 120 ticks × 10 px each way, 16.667 ms target, two in flight')
parser.add_argument('--work-ms', type=float, default=0,
                    help='Synthetic main-thread work before each wheel-driven draw (0–20 ms)')
parser.add_argument('--input-work-ms', type=float, default=0,
                    help='Synthetic work in each wheel handler, before scheduling rAF (0–20 ms)')
args = parser.parse_args()
if any(not 0 <= work <= 20 or (work and not args.wheel)
       for work in [args.work_ms, args.input_work_ms]):
    parser.error('Work options require --wheel and must be between 0 and 20 ms')
base = ['bunx', 'agent-browser', '--session', args.session]


def browser(*command):
    result = subprocess.run(base + list(command), capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


args.output.parent.mkdir(parents=True, exist_ok=True)
load_before = os.getloadavg()
wheel = None
try:
    browser('--headed', 'false' if args.headless else 'true',
            '--args', '--force-device-scale-factor=2,--use-angle=metal', 'open',
            f'http://localhost:{args.port}/scripts/renderer/presentation-control.html'
            f'?user=Perf&saver=0&welcome=0&mode={args.mode}&preserve={args.preserve}')
    browser('set', 'viewport', '1440', '900', '2')
    browser('wait', '--fn', '!!globalThis.capturePresentation')
    browser('wait', '2000')
    if args.wheel:
        # Connection setup precedes capture; same documented CLI wheel gap and
        # bounded input pipeline as capture-window-wheel.py.
        wheel = subprocess.Popen(['bun', 'scripts/renderer/dispatch-input.mjs', args.session,
            'wheel', '10', '16.667', '500', '400', 'wait', '120', '2'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        if wheel.stdout.readline().strip() != 'ready':
            raise RuntimeError('Wheel driver failed to connect: ' + wheel.stderr.read())
        browser('trace', 'start')
        browser('eval', 'beginWheelControl(' + json.dumps({
            'workMs': args.work_ms, 'inputWorkMs': args.input_work_ms}) +
                ");markWheelControl('scroll-forward')")
        wheel.stdin.close()
        wheel.wait(timeout=40)
        if wheel.returncode:
            raise RuntimeError(wheel.stderr.read())
        browser('wait', '1200')
        browser('eval', "markWheelControl('scroll-back')")
        subprocess.run(['bun', 'scripts/renderer/dispatch-input.mjs', args.session,
            'wheel', '-10', '16.667', '500', '400', 'now', '120', '2'], check=True, timeout=40)
        browser('wait', '1200')
        result = json.loads(browser('eval', 'finishWheelControl()'))
        split = next(p['at'] for p in result['phases'] if p['label'] == 'scroll-back')
        forward = [i for i in result['inputs'] if i['at'] < split]
        backward = [i for i in result['inputs'] if i['at'] >= split]
        forward_draws = [d for d in result['controlDraws'] if d['start'] < split]
        backward_draws = [d for d in result['controlDraws'] if d['start'] >= split]
        valid = (len(forward) == len(backward) == 120 and
                 all(i['deltaY'] == 10 for i in forward) and
                 all(i['deltaY'] == -10 for i in backward) and
                 forward[-1]['offset'] == 1200 and backward[-1]['offset'] == 0 and
                 bool(forward_draws) and forward_draws[-1]['offset'] == 1200 and
                 bool(backward_draws) and backward_draws[-1]['offset'] == 0 and
                 all(d['workDuration'] >= args.work_ms for d in result['controlDraws']) and
                 all(i['workDuration'] >= args.input_work_ms for i in result['inputs']))
        capture = {'result': result, 'valid': valid, 'wheelTicksPerDirection': 120,
                   'wheelDelta': 10, 'wheelCadenceMs': 16.667, 'wheelInFlight': 2}
    else:
        browser('trace', 'start')
        capture = json.loads(browser('eval', 'capturePresentation({frames:120,warmup:30})'))
        result = capture
    capture['hostLoad'] = {'before': load_before, 'after': os.getloadavg()}
    capture['protocol'] = ('passive-wheel' if args.wheel else 'raf') + '-metal-dpr2-presentation-control-v2'
    capture['windowMode'] = 'headless' if args.headless else 'headed'
    args.output.with_suffix('.json').write_text(json.dumps(capture, indent=2) + '\n')
    browser('trace', 'stop', str(args.output) + '-trace.json')
    browser('screenshot', str(args.output) + '.png')
    args.output.with_suffix('.console.json').write_text(browser('console', '--json'))
    if args.wheel and not capture['valid']:
        raise RuntimeError('Wheel control missed its requested travel or synthetic work')
    print(json.dumps({'output': str(args.output), 'mode': result['mode'],
                      'dimensions': result['dimensions'], 'context': result['context'],
                      'renderer': result['renderer']}), flush=True)
finally:
    if wheel and wheel.poll() is None:
        wheel.kill()
        wheel.wait()
    browser('close')
