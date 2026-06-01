// Canvas animation e2e (run: `bun scripts/visual/canvas-anim-e2e.mjs`).
// Validates the animation infra (pc-os/time.frame + Canvas controller redraw):
// the frame counter grows (rAF loop runs in-compartment) AND the canvas pixels
// change over time (redraw() re-runs the draw callback each frame).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8778, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:600,height:500}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  await page.evaluate(async()=>{
    globalThis.__h=await globalThis.__pcBoot.launchApp("canvas-anim-probe");
    for(let i=0;i<6;i++)await new Promise(r=>requestAnimationFrame(r));
  });
  const sample=()=>page.evaluate(()=>{
    const root=globalThis.__h.shadowRoot;
    const cv=root.querySelector("canvas");
    let sum=0;
    if(cv){ const ctx=cv.getContext("2d"); const d=ctx.getImageData(0,0,cv.width,cv.height).data; for(let i=0;i<d.length;i+=29) sum+=d[i]; }
    const fEl=[...root.querySelectorAll("*")].find(e=>/^frames: /.test(e.textContent||"")&&e.children.length===0);
    const frames=fEl?+fEl.textContent.replace("frames: ",""):-1;
    return { sum, frames, hasCanvas:!!cv };
  });

  await page.waitForTimeout(120);
  const a=await sample();
  await page.waitForTimeout(400);
  const b=await sample();
  console.log("t1:",JSON.stringify(a),"t2:",JSON.stringify(b));
  check("canvas element rendered", a.hasCanvas);
  check("frame loop runs (counter grows)", b.frames>a.frames && b.frames>5, `t1=${a.frames} t2=${b.frames}`);
  check("canvas animates (pixels change between frames)", a.sum!==b.sum, `sum1=${a.sum} sum2=${b.sum}`);
  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","canvas-anim-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
