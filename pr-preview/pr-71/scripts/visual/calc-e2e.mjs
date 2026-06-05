// Calc app e2e (run: `bun scripts/visual/calc-e2e.mjs`). Launches Calc, drives
// the keypad, asserts the display updates REACTIVELY (the first real app on the
// reactivity fix), and screenshots it.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8760, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:900,height:600}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);
  const r=await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("calc");
    for(let i=0;i<5;i++)await new Promise(r=>requestAnimationFrame(r));
    const root=globalThis.__pcBoot.winRoot("[data-window-body]");
    const press=(label)=>{const b=[...root.querySelectorAll('[role="button"]')].find(x=>(x.textContent||"").trim()===label); if(b)b.dispatchEvent(new MouseEvent("click",{bubbles:true})); return !!b;};
    // find the display: the element with the LCD font-size 26px
    const disp=()=>{const els=[...root.querySelectorAll("span,div")]; const d=els.find(e=>getComputedStyle(e).fontSize==="26px"); return d?d.textContent:null;};
    const before=disp();
    const found=["1","2","+","3","="].map(press);
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,30));
    const after=disp();
    return {before, after, allKeysFound: found.every(Boolean)};
  });
  console.log("display before:",JSON.stringify(r.before),"after 12+3=:",JSON.stringify(r.after));
  check("all pressed keys found", r.allKeysFound);
  check("display starts at 0", r.before==="0", r.before);
  check("display reactively shows 15 (12+3)", r.after==="15", r.after);
  check("no console errors / page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","calc-e2e.png")});
  console.log("screenshot: scripts/visual/calc-e2e.png");
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
