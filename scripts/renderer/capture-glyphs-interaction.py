"""Headed Glyphs filter diagnostic using real key presses and a passive capture.

The trace includes idle waits. Key EventLatency measures search-field feedback;
structural patch -> CPU-presented tile paint is a separate deferred-work metric.
Run sequentially on a real GPU. This does not establish a 60 Hz score.
"""

import argparse
import json
import subprocess
import time
from pathlib import Path
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--port", type=int, required=True)
parser.add_argument("--session", required=True)
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--cadence-ms", type=int, default=125)
parser.add_argument("--attribution", action="store_true",
                    help="Enable damage logs and longer caller stacks; not a scoring run")
args = parser.parse_args()
session = args.session
out = args.output
out.parent.mkdir(parents=True, exist_ok=True)
base=['bunx','agent-browser','--session',session]
def browser(*args):
    r=subprocess.run(base+list(args),capture_output=True,text=True,timeout=120)
    if r.returncode: raise RuntimeError(r.stdout+r.stderr)
    return r.stdout
try:
    browser('--headed','--args','--force-device-scale-factor=2,--use-angle=metal','open',f'http://localhost:{args.port}/?user=Perf&saver=0&welcome=0&renderer=skia')
    browser('set','viewport','1440','900','2')
    browser('eval', "localStorage['yore.skia.damageDebug']='" + ('1' if args.attribution else '0') + "';localStorage['yore.skia.performance']='1';localStorage['yore.skia.layoutThreadDebug']='" + ('1' if args.attribution else '0') + "'")
    browser('reload')
    browser('wait','--fn','!!globalThis.yoreSkiaPerformance')
    browser('wait','5000')
    browser('eval', '''(async()=>{
 const previousStackLimit=Error.stackTraceLimit;
 if(localStorage['yore.skia.damageDebug']==='1')Error.stackTraceLimit=50;
 const {SkiaWidgetRenderer}=await import('/sdk/platform/renderer/skia-renderer.ts');
 const apply=SkiaWidgetRenderer.prototype.apply;
 const changes=[];
 globalThis.glyphsInputProbe={changes,tree:null,stop:()=>{SkiaWidgetRenderer.prototype.apply=apply;Error.stackTraceLimit=previousStackLimit;}};
 SkiaWidgetRenderer.prototype.apply=function(tree,patches){
   const before=tree.scene.size,at=performance.now();
   try{return apply.call(this,tree,patches);}finally{
     if(tree.scene.get(tree.scene.rootId).kind==='application-window'){
       globalThis.glyphsInputProbe.tree=tree;
       if(tree.scene.size!==before&&changes.length<1000)changes.push({at,ended:performance.now(),before,nodes:tree.scene.size,id:tree.scene.rootId});
     }
   }
 };
 await (await import('/scripts/e2e/agent-open.ts')).agentOpen({app:'glyphs'});
})()''')
    browser('wait','2500')
    browser('press','Meta+f')
    browser('wait','300')
    # profiler --categories exports rounded uint64 IDs in agent-browser 0.38.2.
    # trace start/stop preserves Chrome's exact bytes.
    browser('trace','start')
    browser('eval',"(async()=>{const m=await import('/scripts/renderer/browser-interaction.ts');globalThis.glyphsInputProbe.before=globalThis.yoreSkiaLayout?.rows()??null;const start=m.beginInteractionCapture('glyphs-filter');m.markInteractionPhase('typing');return start;})()")
    if args.cadence_ms < 120:
        subprocess.run(['bun', 'scripts/renderer/dispatch-input.mjs', session, 'keys', 'arrow', str(args.cadence_ms)], check=True, timeout=30)
    else:
        deadline=time.monotonic()
        # keyboard type inserts text without per-character keydown in CLI 0.38.2.
        for char in 'arrow':
            browser('press',char)
            deadline+=args.cadence_ms/1000
            time.sleep(max(0,deadline-time.monotonic()))
    browser('eval',"(async()=>{(await import('/scripts/renderer/browser-interaction.ts')).markInteractionPhase('filter-settle');})()")
    browser('wait','1200')
    browser('eval',"(async()=>{(await import('/scripts/renderer/browser-interaction.ts')).markInteractionPhase('clear');})()")
    browser('press','Meta+a')
    browser('press','Backspace')
    browser('wait','1800')
    capture=json.loads(browser('eval',"(async()=>{const result=(await import('/scripts/renderer/browser-interaction.ts')).finishInteractionCapture();const p=globalThis.glyphsInputProbe;p.stop();return {result,changes:p.changes,before:p.before,after:globalThis.yoreSkiaLayout?.rows()??null};})()"))
    keys = [i.get('key') for i in capture['result']['inputs'] if i['type'] == 'keydown']
    if keys != ['a', 'r', 'r', 'o', 'w', 'a', 'Backspace']:
        raise RuntimeError(f'Unexpected key sequence: {keys}')
    capture['protocol']='headed-metal-dpr2-glyphs-filter-keys-v3'
    capture['requestedCadenceMs']=args.cadence_ms
    capture['attribution']=args.attribution
    Path(str(out)+'.json').write_text(json.dumps(capture,indent=2))
    browser('trace','stop',str(out)+'-trace.json')
    Path(str(out)+'.console.json').write_text(browser('console','--json'))
    browser('screenshot',str(out)+'-cleared.png')
    # Visual verification is outside the capture: screenshots force readbacks.
    for char in 'arrow':
        browser('press',char)
    browser('wait','1200')
    browser('screenshot',str(out)+'-filtered.png')
    print(json.dumps({'output':str(out),'frames':len(capture['result']['rendererFrames']),'inputs':capture['result']['inputs'],'after':capture['after']}))
finally:
    browser('close')
