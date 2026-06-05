// ListView virtualization e2e (run: `bun scripts/visual/list-view-e2e.mjs`).
// 1000 items: assert only a window is in the DOM (not 1000), the spacer is full
// height, and scrolling reactively shifts the window to new items.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8761, BASE = `http://localhost:${PORT}`;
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
    await globalThis.__pcBoot.launchApp("list-probe");
    for(let i=0;i<8;i++)await new Promise(r=>requestAnimationFrame(r));
    const root=globalThis.__pcBoot.winRoot("[data-window-body]");
    // the scroller: the div with a big scrollHeight (1000*28 = 28000)
    const scroller=[...root.querySelectorAll("div")].find(d=>d.scrollHeight>5000);
    const itemsRendered=()=>[...root.querySelectorAll("span,div")].map(e=>e.textContent).filter(t=>/^Item \d+$/.test(t||""));
    const initial=itemsRendered();
    const numbers=(arr)=>arr.map(t=>+t.slice(5));
    const before={count:initial.length, min:Math.min(...numbers(initial)), max:Math.max(...numbers(initial)), scrollHeight:scroller?scroller.scrollHeight:0, clientHeight:scroller?scroller.clientHeight:0};
    // scroll down ~5000px → row ~178
    if(scroller){ scroller.scrollTop=5000; scroller.dispatchEvent(new Event("scroll")); }
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,40));
    const after=itemsRendered();
    const afterN=numbers(after);
    return {before, after:{count:after.length, min:Math.min(...afterN), max:Math.max(...afterN)}};
  });
  console.log("before:",JSON.stringify(r.before));
  console.log("after scroll 5000:",JSON.stringify(r.after));
  check("only a window rendered (not 1000)", r.before.count > 0 && r.before.count < 40, "count="+r.before.count);
  check("spacer is full height (1000*28=28000)", r.before.scrollHeight===28000, ""+r.before.scrollHeight);
  check("starts at item 0", r.before.min===0, "min="+r.before.min);
  check("scroll reactively shifted the window (~row 178)", r.after.min>=170 && r.after.min<=180, "min="+r.after.min);
  check("item 0 no longer rendered after scroll", r.after.min>0);
  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","list-view-e2e.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
