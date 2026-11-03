"""Real wheel input in a desktop window, through the documented CLI wheel gap.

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
parser.add_argument('--workload', choices=['glyphs', 'sheet'], default='glyphs')
parser.add_argument('--settled', action='store_true',
                    help='Open and settle before scoring forward/return scrolling')
parser.add_argument('--warm-travel', action='store_true',
                    help='With --settled, traverse the scored range and return before capture')
parser.add_argument('--delta', type=int, default=120,
                    help='Positive CSS pixels per wheel tick; use 60 for Sheet')
parser.add_argument('--ticks', type=int, default=20)
parser.add_argument('--cadence-ms', type=float, default=50,
                    help='Target input spacing; inspect actual page timestamps')
parser.add_argument('--in-flight', type=int, default=1,
                    help='Bounded wheel pipeline; 2 permits 60 Hz despite delayed CDP acks')
parser.add_argument('--headless', action='store_true',
                    help='Use offscreen presentation; measure its interval from the trace')
parser.add_argument('--attribution', action='store_true',
                    help='Collect damage decisions; diagnostic timings are not scores')
parser.add_argument('--profile', action='store_true',
                    help='Collect CPU attribution instead of a presentation trace; not scoring')
parser.add_argument('--layout-probe', action='store_true',
                    help='Record synchronous layout work per scroll/flush; diagnostic, not scoring')
parser.add_argument('--paint-probe', action='store_true',
                    help='Time each root paint/replay separately; diagnostic, not scoring')
parser.add_argument('--presentation-probe', choices=['copy', 'direct'],
                    help='Diagnostic only: resize both arms; direct exposes the GL backing')
parser.add_argument('--scroll-raster-probe', choices=['full', 'copy'],
                    help='Experimental fixed-fixture raster control; not production rendering')
parser.add_argument('--scroll-raster-timings', action='store_true',
                    help='Time experimental eligibility/raster phases; diagnostic, not scoring')
parser.add_argument('--verify-scroll-raster', action='store_true',
                    help='Compare each copied image with a full GPU render; diagnostic only')
parser.add_argument('--atlas-budget-mib', type=int,
                    help='Experimental session-only atlas budget (8–64 MiB); production default is 8')
parser.add_argument('--scroll-copy-policy', choices=['strict', 'offscreen', 'sampled'], default='strict',
                    help='Experimental eligibility: global, offscreen changes, or sampled atlas dependencies plus idle reuse')
args = parser.parse_args()
if args.scroll_copy_policy != 'strict' and not args.scroll_raster_probe:
    parser.error('--scroll-copy-policy requires --scroll-raster-probe')
if args.scroll_raster_timings and not args.scroll_raster_probe:
    parser.error('--scroll-raster-timings requires --scroll-raster-probe')
if args.atlas_budget_mib is not None and not 8 <= args.atlas_budget_mib <= 64:
    parser.error('--atlas-budget-mib must be between 8 and 64')
if args.scroll_raster_probe and not args.settled:
    parser.error('--scroll-raster-probe requires --settled')
if args.verify_scroll_raster and args.scroll_raster_probe != 'copy':
    parser.error('--verify-scroll-raster requires --scroll-raster-probe copy')
if args.warm_travel and not args.settled:
    parser.error('--warm-travel requires --settled')
if args.delta <= 0:
    parser.error('--delta must be positive')
if not 1 <= args.ticks <= 1000 or not 0 < args.cadence_ms <= 1000:
    parser.error('Use 1–1000 ticks and a positive cadence no greater than 1000 ms')
if not 1 <= args.in_flight <= 8:
    parser.error('--in-flight must be 1–8')
base = ['bunx', 'agent-browser', '--session', args.session]

def browser(*command):
    result = subprocess.run(base + list(command), capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout

wheel = None
try:
    browser('--headed', 'false' if args.headless else 'true',
            '--args', '--force-device-scale-factor=2,--use-angle=metal', 'open',
            f'http://localhost:{args.port}/?user=Perf&saver=0&welcome=0&renderer=skia')
    browser('set', 'viewport', '1440', '900', '2')
    browser('eval', "localStorage['yore.skia.performance']='1';localStorage['yore.skia.damageDebug']='" + ('1' if args.attribution else '0') + "'")
    browser('reload')
    browser('wait', '--fn', '!!globalThis.yoreSkiaPerformance')
    browser('wait', '5000')
    if args.atlas_budget_mib is not None:
        browser('eval', """(async()=>{
          const {iconAtlasPictures}=await import('/sdk/platform/renderer/skia-masks.ts');
          // A session-only experiment. Do not expose a mutable production budget API.
          if(!Reflect.set(iconAtlasPictures,'limit',%s*1024*1024))
            throw new Error('Atlas budget override failed');
        })()""" % args.atlas_budget_mib)
    if args.workload == 'sheet':
        # A normal document opened through the file service, not a renderer fixture.
        browser('eval', """(async()=>{
          const cells={};
          for(let row=1;row<=100;row++)for(let col=0;col<10;col++)
            cells[String.fromCharCode(65+col)+row]={v:col===0?'Row '+row:row*col};
          await (await import('/sdk/system/files.ts')).write('/Home/Documents/Scroll benchmark',{
            type:'sheet',creator:'sheet',body:JSON.stringify({version:1,cells,cols:{},rows:{},images:[]})
          });
        })()""")
    open_target = ({'file': '/Home/Documents/Scroll benchmark', 'with': 'sheet'}
                   if args.workload == 'sheet' else {'app': 'glyphs'})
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
        'wheel', str(args.delta), str(args.cadence_ms), '500', '400', 'wait', str(args.ticks), str(args.in_flight)], stdin=subprocess.PIPE,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    if wheel.stdout.readline().strip() != 'ready':
        raise RuntimeError('Wheel driver failed to connect: ' + wheel.stderr.read())
    if args.profile:
        browser('profiler', 'start', '--categories',
                'devtools.timeline,disabled-by-default-devtools.timeline,'
                'disabled-by-default-v8.cpu_profiler,blink.user_timing,v8.execute')
    else:
        browser('trace', 'start')
    browser('eval', """(async()=>{
      const {SkiaWidgetRenderer,SkiaTree}=await import('/sdk/platform/renderer/skia-renderer.ts');
      const {SkiaMasks,iconAtlasPictures}=await import('/sdk/platform/renderer/skia-masks.ts');
      const apply=SkiaWidgetRenderer.prototype.apply, set=SkiaMasks.prototype.set, scroll=SkiaTree.prototype.scrollTo;
      const probe=globalThis.windowWheelProbe={changes:[],requests:[],damage:[],scrolls:[],maskSamples:[],damageOverflow:false,scrollOverflow:false,tree:null};
      probe.sampleMasks=label=>{
        const cache=probe.tree?.masks.cache;
        if(cache)probe.maskSamples.push({label,at:performance.now(),...cache.stats,
          atlasBudgetLimit:iconAtlasPictures.limit,atlasBudgetBytes:iconAtlasPictures.bytes,
          atlasPages:iconAtlasPictures.size,
          atlasSizes:[...cache.atlases].map(([key,pages])=>({key,pages:pages.length,
            sprites:pages.reduce((sum,page)=>sum+page.slots.size,0)})),
          pendingAtlas:cache.atlasJobs.size,pendingRestore:cache.rebuilding.size});
      };
      const info=console.info;
      if(localStorage['yore.skia.damageDebug']==='1')console.info=function(message,detail,...rest){
        if(typeof message==='string'&&message.startsWith('[skia-damage-debug]')){
          if(probe.damage.length<5000)probe.damage.push({at:performance.now(),message,detail:structuredClone(detail)});
          else probe.damageOverflow=true;
        }
        return info.call(this,message,detail,...rest);
      };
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
      SkiaTree.prototype.scrollTo=function(id,left,top){
        const before=this.scrollOffsets.get(id)?.top??0;
        const result=scroll.call(this,id,left,top);
        const after=this.scrollOffsets.get(id)?.top??0;
        if(before!==after&&this.scene.get(this.scene.rootId).kind==='application-window'){
          if(probe.scrolls.length<2000)probe.scrolls.push({at:performance.now(),root:this.scene.rootId,id,before,after});
          else probe.scrollOverflow=true;
        }
        return result;
      };
      probe.stop=()=>{SkiaWidgetRenderer.prototype.apply=apply;SkiaMasks.prototype.set=set;SkiaTree.prototype.scrollTo=scroll;console.info=info;};
    })()""")
    if args.layout_probe:
        browser('eval', """(async()=>{
          const {SkiaTree}=await import('/sdk/platform/renderer/skia-renderer.ts');
          const {SceneLayout}=await import('/sdk/platform/renderer/scene-layout.ts');
          const p=globalThis.windowWheelProbe;
          const flush=SkiaTree.prototype.flush, layout=SceneLayout.prototype.flush;
          const scroll=SkiaTree.prototype.scrollTo, stop=p.stop;
          const stack=[];let activeScroll=null, sequence=0;
          p.layoutWork=[];p.layoutOverflow=false;
          const record=entry=>{
            if(p.layoutWork.length<20000)p.layoutWork.push(entry);
            else p.layoutOverflow=true;
          };
          SkiaTree.prototype.scrollTo=function(id,left,top){
            const previous=activeScroll, at=performance.now();
            activeScroll=++sequence;
            const entry={kind:'scroll',sequence:activeScroll,parentScroll:previous,at,root:this.scene.rootId,
              structureBefore:this.scene.structureRevision,revisionBefore:this.scene.revision};
            try{return scroll.call(this,id,left,top);}
            finally{
              record({...entry,ms:performance.now()-at,structureAfter:this.scene.structureRevision,
                revisionAfter:this.scene.revision});
              activeScroll=previous;
            }
          };
          SkiaTree.prototype.flush=function(...args){
            const at=performance.now();
            const entry={kind:'flush',sequence:++sequence,scroll:activeScroll,at,
              root:this.scene.rootId,engineCalls:0,engineMs:0};
            stack.push(entry);
            try{return flush.apply(this,args);}
            finally{stack.pop();record({...entry,ms:performance.now()-at});}
          };
          SceneLayout.prototype.flush=function(scene,...args){
            const at=performance.now(),parent=stack.at(-1);
            try{return layout.call(this,scene,...args);}
            finally{
              const ms=performance.now()-at;
              if(parent){parent.engineCalls++;parent.engineMs+=ms;}
              record({kind:'layout',at,ms,scroll:activeScroll,flush:parent?.sequence??null,
                root:scene.rootId,revision:scene.revision,structure:scene.structureRevision,
                nodes:scene.size,styled:this.lastFlushStyled,visited:this.lastFlushVisited,
                passes:this.lastFlushPasses});
            }
          };
          p.stop=()=>{
            SkiaTree.prototype.flush=flush;SceneLayout.prototype.flush=layout;
            SkiaTree.prototype.scrollTo=scroll;stop();
          };
        })()""")
    if args.paint_probe:
        browser('eval', """(async()=>{
          const {SkiaTree}=await import('/sdk/platform/renderer/skia-renderer.ts');
          const {SkiaMasks}=await import('/sdk/platform/renderer/skia-masks.ts');
          const p=globalThis.windowWheelProbe;
          const paint=SkiaTree.prototype.paintCached,invalidate=SkiaTree.prototype.invalidate,
            atlasReady=SkiaMasks.prototype.atlasReady,stop=p.stop;
          const dependencies=new Map();let atlasNotification=null,sequence=0;
          p.paintWork=[];p.paintInvalidations=[];p.paintOverflow=false;
          SkiaMasks.prototype.atlasReady=function(variants){
            const previous=atlasNotification;
            atlasNotification={sequence:++sequence,variants:variants.size};
            try{return atlasReady.call(this,variants);}finally{atlasNotification=previous;}
          };
          SkiaTree.prototype.invalidate=function(){
            if(p.paintInvalidations.length<20000)p.paintInvalidations.push({
              at:performance.now(),root:this.scene.rootId,atlasNotification});
            else p.paintOverflow=true;
            return invalidate.call(this);
          };
          SkiaTree.prototype.paintCached=function(...args){
            const at=performance.now(),root=this.scene.rootId,node=this.scene.get(root),
              cache=this.masks.cache,prior=dependencies.get(root),sampled=new Set();
            const changedAtlasVariants=prior
              ? [...prior].filter(([key,version])=>cache.atlasVersion(key)!==version).length : null;
            // Display-list recording samples these variants; replay does not.
            // Window rasters have their own nested collector, so do not infer
            // their dependencies from this outer observer.
            try{return cache.collectAtlasVariants(sampled,()=>paint.apply(this,args));}
            finally{
              const ms=performance.now()-at;
              if(node.kind!=='application-window'&&sampled.size)
                dependencies.set(root,new Map([...sampled].map(key=>[key,cache.atlasVersion(key)])));
              if(p.paintWork.length<20000)p.paintWork.push({at,ms,root,
                kind:node.kind,elementId:node.state.content.elementId??null,nodes:this.scene.size,
                sampledVariants:sampled.size,changedAtlasVariants,
                scene:this.scene.revision,masks:this.masks.revision,images:this.images.revision,
                layout:this.hitRevision});
              else p.paintOverflow=true;
            }
          };
          p.stop=()=>{SkiaTree.prototype.paintCached=paint;SkiaTree.prototype.invalidate=invalidate;
            SkiaMasks.prototype.atlasReady=atlasReady;stop();};
        })()""")
    open_call = "await (await import('/scripts/e2e/agent-open.ts')).agentOpen(" + json.dumps(open_target) + ");"
    if args.settled:
        browser('eval', '(async()=>{' + open_call + '})()')
        browser('wait', '2000')
    warm_travel = None
    if args.warm_travel:
        # Real input warms the same rows and resource routes through normal app
        # behavior. Keep both gestures and their settling outside the marks.
        started = float(browser('eval', 'performance.now()'))
        for delta in [args.delta, -args.delta]:
            subprocess.run(['bun', 'scripts/renderer/dispatch-input.mjs', args.session,
                            'wheel', str(delta), str(args.cadence_ms), '500', '400',
                            'now', str(args.ticks), str(args.in_flight)], check=True,
                           timeout=30 + args.ticks * args.cadence_ms / 1000)
            browser('wait', '1200')
            if delta > 0:
                turning = float(browser('eval', 'performance.now()'))
        warm_travel = json.loads(browser('eval', """(async()=>{
          const {validateWheelTravel}=await import('/scripts/renderer/performance-stats.ts');
          return validateWheelTravel(globalThis.windowWheelProbe.scrolls,%s,%s,performance.now(),%s);
        })()""" % (started, turning, args.ticks * args.delta)))
        if not warm_travel['valid']:
            raise RuntimeError('Warm-up missed its requested travel: ' + json.dumps(warm_travel))
    if args.scroll_raster_probe:
        browser('eval', """(async()=>{
          const p=globalThis.windowWheelProbe;
          const {installScrollRasterProbe}=await import('/scripts/renderer/scroll-raster-probe.ts');
          const probe=installScrollRasterProbe(p.tree,()=>p.scrolls.at(-1)?.id,%s,%s,%s,%s);
          p.scrollRaster=probe.stats;
          p.verifyScrollRaster=()=>probe.verifyNextPaint();
          p.stopScrollRaster=()=>probe.stop();
        })()""" % (json.dumps(args.scroll_raster_probe),json.dumps(args.verify_scroll_raster),json.dumps(args.scroll_copy_policy),json.dumps(args.scroll_raster_timings)))
    browser('eval', """(async()=>{
      const m=await import('/scripts/renderer/browser-interaction.ts');
      globalThis.windowWheelProbe.sampleMasks('start');
      m.beginInteractionCapture(%s);m.markInteractionPhase(%s);
      %s
    })()""" % (json.dumps(args.workload+'-wheel'),
                json.dumps('scroll-forward' if args.settled else 'open-and-wheel'),
                '' if args.settled else open_call))
    wheel.stdin.close()
    input_timeout = 30 + args.ticks * args.cadence_ms / 1000
    wheel.wait(timeout=input_timeout)
    if wheel.returncode:
        raise RuntimeError(wheel.stderr.read())
    browser('wait', '1200')
    browser('eval', "(async()=>{globalThis.windowWheelProbe.sampleMasks('turn');(await import('/scripts/renderer/browser-interaction.ts')).markInteractionPhase('scroll-back');})()")
    subprocess.run(['bun', 'scripts/renderer/dispatch-input.mjs', args.session,
                    'wheel', str(-args.delta), str(args.cadence_ms), '500', '400', 'now', str(args.ticks), str(args.in_flight)], check=True, timeout=input_timeout)
    browser('wait', '1200')
    capture = json.loads(browser('eval', """(async()=>{
      const result=(await import('/scripts/renderer/browser-interaction.ts')).finishInteractionCapture();
      const p=globalThis.windowWheelProbe;p.sampleMasks('end');p.stop();
      if(p.damageOverflow)throw new Error('Damage attribution capacity exceeded');
      if(p.scrollOverflow)throw new Error('Scroll observation capacity exceeded');
      if(p.layoutOverflow)throw new Error('Layout observation capacity exceeded');
      if(p.paintOverflow)throw new Error('Paint observation capacity exceeded');
      if(p.scrollRaster?.overflow)throw new Error('Scroll raster capture capacity exceeded');
      const {validateWheelTravel}=await import('/scripts/renderer/performance-stats.ts');
      const scrollValidation=validateWheelTravel(p.scrolls,result.started,
        result.phases.find(p=>p.label==='scroll-back').at,result.ended,%s);
      return {result,changes:p.changes,requests:p.requests,damage:p.damage,scrolls:p.scrolls,maskSamples:p.maskSamples,scrollValidation,layout:globalThis.yoreSkiaLayout?.rows()??null,layoutWork:p.layoutWork??null,paintWork:p.paintWork??null,paintInvalidations:p.paintInvalidations??null,scrollRaster:p.scrollRaster??null};
    })()""" % json.dumps(args.ticks * args.delta if args.settled else None)))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    capture['attribution'] = args.attribution or args.layout_probe or args.paint_probe or args.verify_scroll_raster or args.scroll_raster_timings
    capture['profiled'] = args.profile
    capture['layoutProbe'] = args.layout_probe
    capture['paintProbe'] = args.paint_probe
    capture['scrollRasterProbe'] = args.scroll_raster_probe
    capture['scrollRasterTimings'] = args.scroll_raster_timings
    capture['verifyScrollRaster'] = args.verify_scroll_raster
    capture['atlasBudgetMiB'] = args.atlas_budget_mib
    capture['scrollCopyPolicy'] = args.scroll_copy_policy
    capture['workload'] = args.workload
    capture['settled'] = args.settled
    capture['warmTravel'] = warm_travel
    capture['wheelDelta'] = args.delta
    capture['wheelTicksPerDirection'] = args.ticks
    capture['wheelCadenceMs'] = args.cadence_ms
    capture['wheelInFlight'] = args.in_flight
    capture['windowMode'] = 'headless' if args.headless else 'headed'
    capture['presentationProbe'] = args.presentation_probe
    if args.presentation_probe == 'direct':
        capture['presentationProbeStats'] = json.loads(browser('eval', 'globalThis.directPresentationProbe'))
        if (capture['presentationProbeStats']['backings'] != 2 or
                not capture['presentationProbeStats']['omittedCopies'] or
                capture['presentationProbeStats']['omittedClears'] != capture['presentationProbeStats']['omittedCopies']):
            raise RuntimeError('Direct probe must observe two resized backings and omit matched clears/copies')
    args.output.with_suffix('.json').write_text(json.dumps(capture, indent=2))
    if args.profile:
        browser('profiler', 'stop', str(args.output)+'-profile.trace.json')
    else:
        browser('trace', 'stop', str(args.output)+'-trace.json')
    browser('screenshot', str(args.output)+'.png')
    if args.scroll_copy_policy == 'sampled' and args.scroll_raster_probe == 'copy':
        if not capture['scrollRaster']['copied']:
            # A known hazard can reject the entire fixture. Preserve artifacts
            # and report that directly instead of waiting for an impossible
            # verified reuse and eventually producing a generic timeout.
            raise RuntimeError('No eligible scroll copies: ' + json.dumps({
                'fullReasons': capture['scrollRaster']['fullReasons'],
                'hazards': capture['scrollRaster'].get('hazardDetails', [])}))
        # Outside both scoring marks and tracing: verify the image retained by
        # the actual timed run, not only a separate readback-heavy oracle run.
        before = json.loads(browser('eval', 'globalThis.windowWheelProbe.verifyScrollRaster()'))
        browser('wait', '--fn', 'globalThis.windowWheelProbe.scrollRaster.verified > ' + str(before))
        final = json.loads(browser('eval', '''(()=>{
          const s=globalThis.windowWheelProbe.scrollRaster;
          return {before:%s,verified:s.verified,verifiedReuses:s.verifiedReuses,
            maximumDelta:s.maximumDelta,differingPixels:s.differingPixels,
            failures:s.failures,lastPaint:s.frames.at(-1)};
        })()''' % json.dumps(before)))
        capture['finalRasterVerification'] = final
        args.output.with_suffix('.json').write_text(json.dumps(capture, indent=2))
        if final['maximumDelta'] or not final['lastPaint']['reused']:
            raise RuntimeError('Final scored raster was not reused byte-exactly: ' + json.dumps(final))
    if args.scroll_raster_probe:
        browser('eval', 'globalThis.windowWheelProbe.stopScrollRaster()')
    args.output.with_suffix('.console.json').write_text(browser('console','--json'))
    if args.verify_scroll_raster and (not capture['scrollRaster']['verifiedCopies'] or
                                     (args.scroll_copy_policy == 'sampled' and not capture['scrollRaster']['verifiedReuses']) or
                                     capture['scrollRaster']['maximumDelta']):
        raise RuntimeError('Copy/reuse verification was empty or differed from full renders: ' +
                           json.dumps({k:v for k,v in capture['scrollRaster'].items() if k != 'frames'}))
    if not capture['scrollValidation']['valid']:
        raise RuntimeError('Wheel workload missed or clamped its requested scroll distance: ' + json.dumps(capture['scrollValidation']))
    print(json.dumps({'output':str(args.output),'frames':len(capture['result']['rendererFrames']),
                      'inputs':len(capture['result']['inputs'])}), flush=True)
finally:
    if wheel and wheel.poll() is None:
        wheel.kill()
        wheel.wait()
    browser('close')
