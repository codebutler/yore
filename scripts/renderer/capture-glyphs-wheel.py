"""Real wheel input during Glyphs open, through the documented CLI wheel gap.

Connect CDP before opening so connection/CLI startup cannot delay wheel input
until after population. The resulting timestamps determine whether it overlapped.
"""
import argparse
import json
import subprocess
from pathlib import Path

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--port', type=int, required=True)
parser.add_argument('--session', required=True)
parser.add_argument('--output', type=Path, required=True)
parser.add_argument('--presentation-probe', choices=['copy', 'direct'],
                    help='Diagnostic only: resize both arms; direct exposes the GL backing')
args = parser.parse_args()
base = ['bunx', 'agent-browser', '--session', args.session]

def browser(*command):
    result = subprocess.run(base + list(command), capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout

wheel = None
try:
    browser('--headed', '--args', '--force-device-scale-factor=2,--use-angle=metal', 'open',
            f'http://localhost:{args.port}/?user=Perf&saver=0&welcome=0&renderer=skia')
    browser('set', 'viewport', '1440', '900', '2')
    browser('eval', "localStorage['yore.skia.performance']='1';localStorage['yore.skia.damageDebug']='0'")
    browser('reload')
    browser('wait', '--fn', '!!globalThis.yoreSkiaPerformance')
    browser('wait', '5000')
    if args.presentation_probe:
        if args.presentation_probe == 'direct':
            browser('eval', """(async()=>{
              const {installDirectPresentationProbe}=await import('/scripts/renderer/direct-presentation-probe.js');
              installDirectPresentationProbe();
            })()""")
        # Both arms recreate the presentation surface before the capture.
        browser('set', 'viewport', '1439', '900', '2')
        browser('wait', '250')
        browser('set', 'viewport', '1440', '900', '2')
        browser('wait', '1000')
    wheel = subprocess.Popen(['bun', 'scripts/renderer/dispatch-input.mjs', args.session,
        'wheel', '120', '50', '500', '400', 'wait'], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if wheel.stdout.readline().strip() != 'ready':
        raise RuntimeError('Wheel driver failed to connect: ' + wheel.stderr.read())
    browser('trace', 'start')
    browser('eval', """(async()=>{
      const {SkiaWidgetRenderer}=await import('/sdk/platform/renderer/skia-renderer.ts');
      const {SkiaMasks}=await import('/sdk/platform/renderer/skia-masks.ts');
      const apply=SkiaWidgetRenderer.prototype.apply, set=SkiaMasks.prototype.set;
      const probe=globalThis.glyphsWheelProbe={changes:[],requests:[],tree:null};
      SkiaWidgetRenderer.prototype.apply=function(tree,patches){
        const before=tree.scene.size;
        const result=apply.call(this,tree,patches);
        if(tree.scene.get(tree.scene.rootId).kind==='application-window') {
          probe.tree=tree;
          if(probe.changes.length<2000)probe.changes.push({at:performance.now(),before,nodes:tree.scene.size});
        }
        return result;
      };
      SkiaMasks.prototype.set=async function(id,source){
        if(typeof id!=='number')return set.call(this,id,source);
        const entry={at:performance.now(),ready:null};probe.requests.push(entry);
        const result=await set.call(this,id,source);entry.ready=performance.now();return result;
      };
      probe.stop=()=>{SkiaWidgetRenderer.prototype.apply=apply;SkiaMasks.prototype.set=set;};
      const m=await import('/scripts/renderer/browser-interaction.ts');
      m.beginInteractionCapture('glyphs-wheel-open');m.markInteractionPhase('open-and-wheel');
      await (await import('/scripts/e2e/agent-open.ts')).agentOpen({app:'glyphs'});
    })()""")
    wheel.stdin.close()
    wheel.wait(timeout=30)
    if wheel.returncode:
        raise RuntimeError(wheel.stderr.read())
    browser('wait', '1200')
    browser('eval', "(async()=>{(await import('/scripts/renderer/browser-interaction.ts')).markInteractionPhase('scroll-back');})()")
    subprocess.run(['bun', 'scripts/renderer/dispatch-input.mjs', args.session,
                    'wheel', '-120', '50', '500', '400'], check=True, timeout=30)
    browser('wait', '1200')
    capture = json.loads(browser('eval', """(async()=>{
      const result=(await import('/scripts/renderer/browser-interaction.ts')).finishInteractionCapture();
      const p=globalThis.glyphsWheelProbe;p.stop();
      return {result,changes:p.changes,requests:p.requests,layout:globalThis.yoreSkiaLayout?.rows()??null};
    })()"""))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    capture['presentationProbe'] = args.presentation_probe
    if args.presentation_probe == 'direct':
        capture['presentationProbeStats'] = json.loads(browser('eval', 'globalThis.directPresentationProbe'))
        if (capture['presentationProbeStats']['backings'] != 2 or
                not capture['presentationProbeStats']['omittedCopies'] or
                capture['presentationProbeStats']['omittedClears'] != capture['presentationProbeStats']['omittedCopies']):
            raise RuntimeError('Direct probe must observe two resized backings and omit matched clears/copies')
    args.output.with_suffix('.json').write_text(json.dumps(capture, indent=2))
    browser('trace', 'stop', str(args.output)+'-trace.json')
    browser('screenshot', str(args.output)+'.png')
    args.output.with_suffix('.console.json').write_text(browser('console','--json'))
    print(json.dumps({'output':str(args.output),'frames':len(capture['result']['rendererFrames']),
                      'inputs':len(capture['result']['inputs'])}), flush=True)
finally:
    if wheel and wheel.poll() is None:
        wheel.kill()
        wheel.wait()
    browser('close')
