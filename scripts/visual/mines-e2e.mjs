// Mines e2e (run: `bun scripts/visual/mines-e2e.mjs`).
// Verifies the windowed Minesweeper: board renders on a canvas, right-click
// flags (remaining decrements + board redraws), left-click reveals (board
// redraws + the clock starts), New Game resets timer + remaining. The pure game
// logic is covered by engine.test.ts; this checks the canvas/interaction wiring.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8781, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
const raf=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:900,height:700}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("mines");
    for(let i=0;i<10;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,150));
  });
  const read=()=>page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-mines-state]");
    const cv=root.querySelector("canvas");
    let sum=0; if(cv){const ctx=cv.getContext("2d");const d=ctx.getImageData(0,0,cv.width,cv.height).data;for(let i=0;i<d.length;i+=37)sum+=d[i];}
    const txt=(sel)=>{const e=root.querySelector(sel);return e?e.textContent:null;};
    return { hasCanvas:!!cv, sum, remaining:txt("[data-mines-remaining]"), timer:txt("[data-mines-timer]"), state:txt("[data-mines-state]") };
  });
  // dispatch a mouse event at cell (c,r)'s center on the canvas.
  const at=(type,c,r,button=0)=>page.evaluate(({type,c,r,button})=>{
    const cv=globalThis.__pcBoot.winRoot("[data-mines-state]").querySelector("canvas");
    const rect=cv.getBoundingClientRect();
    const ev=new MouseEvent(type,{bubbles:true,cancelable:true,button,clientX:rect.left+c*40+20,clientY:rect.top+r*40+20});
    cv.dispatchEvent(ev);
  },{type,c,r,button});

  // --- 1. board + statusbar render ----------------------------------------
  let s=await read();
  console.log("mines@start:",JSON.stringify({remaining:s.remaining,timer:s.timer,state:s.state}));
  check("canvas board rendered", s.hasCanvas && s.sum>0, "sum="+s.sum);
  check("statusbar shows mine count (023) + timer (000)", s.remaining==="023" && s.timer==="000", `rem=${s.remaining} t=${s.timer}`);

  // --- 2. right-click flags (fresh board → cell is unrevealed) -------------
  const sumBefore=s.sum;
  await at("contextmenu",1,1,2);
  await raf(page); await page.waitForTimeout(60);
  s=await read();
  check("right-click flags (remaining 023 → 022)", s.remaining==="022", "rem="+s.remaining);
  check("flag redrew the board", s.sum!==sumBefore, `before=${sumBefore} after=${s.sum}`);

  // --- 3. left-click reveals + starts the clock ----------------------------
  const sumPreReveal=s.sum;
  await at("click",8,6,0);
  await raf(page); await page.waitForTimeout(60);
  s=await read();
  check("left-click reveals (board redrew)", s.sum!==sumPreReveal, `before=${sumPreReveal} after=${s.sum}`);
  // Wait past a full second-boundary (the interval ticks on 1s marks from mount,
  // so a short wait can land before the first tick ≥1s after startMs).
  await page.waitForTimeout(2200);
  s=await read();
  check("clock started after first reveal (timer > 000)", Number(s.timer)>0, "timer="+s.timer);

  // --- 4. New Game resets ---------------------------------------------------
  await page.evaluate(()=>{
    const b=[...globalThis.__pcBoot.winRoot("[data-mines-state]").querySelectorAll('[role="button"]')].find(x=>x.textContent.trim()==="New Game");
    b.dispatchEvent(new MouseEvent("click",{bubbles:true}));
  });
  await raf(page); await page.waitForTimeout(80);
  s=await read();
  check("New Game resets timer (000) + remaining (023)", s.timer==="000" && s.remaining==="023" && s.state==="", `t=${s.timer} rem=${s.remaining} st='${s.state}'`);

  check("no console/page errors", errs.length===0, errs.join(" | "));
  // reveal a few cells for a representative screenshot
  await at("click",4,3,0); await at("click",11,8,0); await page.waitForTimeout(120);
  await page.screenshot({path:join(REPO,"scripts","visual","mines-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
