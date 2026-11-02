"""Cold Glyphs open through the pinned agent-browser CLI, one fresh session per run.

Run sequentially against isolated baseline/candidate servers, alternating AB/BA.
This records CPU presentation, not display feedback. Network/OS caches stay warm.
"""

import argparse
import json
import os
from pathlib import Path
import subprocess

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--port", type=int, required=True)
parser.add_argument("--session", required=True)
parser.add_argument("--output", type=Path, required=True)
parser.add_argument("--expect-threads", type=int, required=True)
parser.add_argument("--profile", action="store_true",
                    help="Capture CPU attribution; profiled timings are not startup scores")
parser.add_argument("--immediate-reads", action="store_true",
                    help="Diagnostic control: bypass the mask request-start budget after boot")
parser.add_argument("--realize-all", action="store_true",
                    help="Diagnostic TileGrid control: realize the whole model, separating structure from node count")
parser.add_argument(
    "--bulk-hold", action="store_true",
    help="Reproduce a delayed bulk layout; not a timing score",
)
args = parser.parse_args()
args.output.parent.mkdir(parents=True, exist_ok=True)
base = ["bunx", "agent-browser", "--session", args.session]


def browser(*command):
    result = subprocess.run(base + list(command), capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError(result.stdout + result.stderr)
    return result.stdout


load_before = os.getloadavg()
try:
    browser(
        "--headed", "--args", "--force-device-scale-factor=2,--use-angle=metal",
        "open", f"http://localhost:{args.port}/?user=Perf&saver=0&welcome=0&renderer=skia",
    )
    browser("set", "viewport", "1440", "900", "2")
    browser("eval", """for (const key of [
      'yore.skia.iconCacheDebug','yore.skia.performance','yore.skia.layoutThreadDebug'
    ]) localStorage[key]='1';""")
    if args.bulk_hold:
        browser("eval", "localStorage['yore.skia.layoutThread']='auto';")
    browser("reload")
    browser("wait", "--fn", "!!globalThis.yoreSkiaIconCache")
    browser("eval", """(async()=>{
      const {APPS}=await import('/sdk/system/apps.ts');
      for(let i=0;i<200;i++) {
        if(APPS.glyphs) return true;
        await new Promise(r=>setTimeout(r,50));
      }
      throw new Error('Glyphs registration timed out');
    })()""")
    browser("wait", "5000")
    boot = json.loads(browser("eval", """(async()=>{
      const {layoutThreadCount}=await import('/sdk/platform/renderer/skia-layout-thread.ts');
      const {skiaFrameProfiler}=await import('/sdk/platform/renderer/skia-performance.ts');
      const frames=skiaFrameProfiler.frames();
      const stamps=[];
      await new Promise(resolve=>{
        const tick=t=>{stamps.push(t);if(stamps.length===25)resolve();else requestAnimationFrame(tick);};
        requestAnimationFrame(tick);
      });
      return {threads:layoutThreadCount(),frames,
        paints:performance.getEntriesByType('paint').map(e=>({name:e.name,start:e.startTime})),
        rafIntervals:stamps.slice(1).map((t,i)=>t-stamps[i])};
    })()"""))
    if boot["threads"] != args.expect_threads:
        raise RuntimeError(f"Expected {args.expect_threads} worker(s) before open, got {boot['threads']}")
    if args.realize_all and not args.bulk_hold:
        browser("eval", """(async()=>{
          const {TileGrid}=await import('/sdk/gui/lists.ts');
          const keys=TileGrid.prototype.keys;
          TileGrid.prototype.keys=function(ids){this.overscan(1e9);return keys.call(this,ids);};
        })()""")
    if args.immediate_reads:
        browser("eval", """(async()=>{
          const {SkiaMaskJobs}=await import('/sdk/platform/renderer/skia-mask-jobs.ts');
          const enqueue=SkiaMaskJobs.prototype.enqueue;
          SkiaMaskJobs.prototype.enqueue=function(run,kind,priority){
            return kind==='read' ? run() : enqueue.call(this,run,kind,priority);
          };
        })()""")
    if args.profile:
        browser("profiler", "start", "--categories",
                "devtools.timeline,disabled-by-default-devtools.timeline,"
                "disabled-by-default-v8.cpu_profiler,blink.user_timing,v8.execute")
    if args.bulk_hold:
        capture = json.loads(browser("eval", """(async()=>{
          const {captureBulkLayoutHold}=await import('/scripts/renderer/bulk-layout-hold.js');
          return await captureBulkLayoutHold();
        })()"""))
    else:
        capture = json.loads(browser("eval", """(async()=>{
          const {captureMaskPopulation}=await import('/scripts/renderer/mask-population.ts');
          const {agentOpen}=await import('/scripts/e2e/agent-open.ts');
          const result=await captureMaskPopulation(()=>agentOpen({app:'glyphs'}));
          return {result,layout:globalThis.yoreSkiaLayout.rows()};
        })()"""))
    if args.profile:
        browser("profiler", "stop", str(args.output.with_suffix('.profile.trace.json')))
    capture["profiled"] = args.profile
    capture["immediateReads"] = args.immediate_reads
    capture["realizeAll"] = args.realize_all or args.bulk_hold
    capture["boot"] = boot
    capture["hostLoad"] = {"before": load_before, "after": os.getloadavg()}
    capture["protocol"] = ("controlled-bulk-hold-v2-realize-all" if args.bulk_hold else
                           "headed-metal-dpr2-fresh-session-reload-5s-idle-v1")
    if args.profile:
        capture["protocol"] += "-profiled-attribution-only"
    args.output.write_text(json.dumps(capture, indent=2) + "\n")
    args.output.with_suffix(".console.json").write_text(browser("console", "--json"))
    browser("screenshot", str(args.output.with_suffix(".png")))
    print(json.dumps({"output": str(args.output),
                      "metrics": capture.get("result", {}).get("metrics", capture.get("stats")),
                      "layout": capture.get("layout", capture.get("current"))}), flush=True)
finally:
    browser("close")
