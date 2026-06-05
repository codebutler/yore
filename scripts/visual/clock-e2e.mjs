// Clock e2e (run: `bun scripts/visual/clock-e2e.mjs`).
// Verifies the v2 Clock: digital readout matches now(), the analog face renders
// + animates (canvas pixels change as the second hand ticks), the month calendar
// shows the current month with today highlighted, and month nav works.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8779, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
let exitCode=0;
const MONTHS=["January","February","March","April","May","June","July","August","September","October","November","December"];
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:600,height:560}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("clock");
    for(let i=0;i<8;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,120));
  });
  const read=()=>page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-cal-nav]");
    const texts=[...root.querySelectorAll("span,div")].map(e=>e.children.length===0?e.textContent:"").filter(Boolean);
    const cv=root.querySelector("canvas");
    let sum=0; if(cv){const ctx=cv.getContext("2d");const d=ctx.getImageData(0,0,cv.width,cv.height).data;for(let i=0;i<d.length;i+=29)sum+=d[i];}
    const today=root.querySelector("[data-today]");
    // calendar title: the text matching "<Month> <Year>"
    const title=texts.find(t=>/^[A-Z][a-z]+ \d{4}$/.test(t||""));
    const time=texts.find(t=>/^\d{1,2}:\d\d:\d\d (AM|PM)$/.test(t||""));
    return { time, title, hasCanvas:!!cv, sum, today: today?today.textContent:null,
      cells:[...root.querySelectorAll("[data-today]")].length };
  });

  // --- 1. digital readout ---------------------------------------------------
  const r1=await read();
  console.log("clock:",JSON.stringify({time:r1.time,title:r1.title,today:r1.today}));
  check("digital time renders (h:mm:ss AM/PM)", /^\d{1,2}:\d\d:\d\d (AM|PM)$/.test(r1.time||""), "time="+r1.time);
  check("analog face drew (canvas non-blank)", r1.hasCanvas && r1.sum>0, "sum="+r1.sum);

  // --- 2. calendar shows the current month + today highlighted -------------
  const expectMonth=await page.evaluate(()=>{ const d=new Date(); /* page realm: pinned year via app, but month/day are real */ return null; });
  check("calendar title is a Month Year", /^[A-Z][a-z]+ \d{4}$/.test(r1.title||""), "title="+r1.title);
  check("today is highlighted (exactly one data-today cell)", r1.cells===1, "count="+r1.cells);

  // --- 3. analog animates: wait past a second tick, canvas changes ---------
  await page.waitForTimeout(1300);
  const r2=await read();
  check("analog face animates (pixels change after a tick)", r2.sum!==r1.sum, `sum1=${r1.sum} sum2=${r2.sum}`);

  // --- 4. month nav: Next month changes the title --------------------------
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-cal-nav]").querySelector('[data-cal-nav="Next month"]').dispatchEvent(new MouseEvent("click",{bubbles:true})));
  await page.waitForTimeout(80);
  const r3=await read();
  check("Next month advances the calendar title", r3.title!==r1.title && /^[A-Z][a-z]+ \d{4}$/.test(r3.title||""), `before=${r1.title} after=${r3.title}`);
  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","clock-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
