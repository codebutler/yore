// Filer persistence e2e (run: `bun scripts/visual/filer-persist-e2e.mjs`).
// pc-os/storage round-trip: set view=list + hide the sidebar, RELOAD the page
// (fresh boot + compartment), relaunch Filer, and assert both prefs restored.
// Proves the pc-os/storage facade is usable from an app (the typing fix) and
// persists per-app across launches.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8777, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
const raf=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  // one persistent context so localStorage survives the reload
  const page=await browser.newPage({viewport:{width:900,height:600}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  // session 1: launch filer, switch to list view, hide the sidebar
  await page.evaluate(async()=>{
    const vfs=globalThis.__pcBoot.vfs; try{ await vfs.mkdir("/Home/Documents"); }catch{}
    await globalThis.__pcBoot.launchApp("filer");
    for(let i=0;i<10;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,150));
    globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector('[data-view="list"]').dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await new Promise(r=>setTimeout(r,60));
    globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-sidebar-toggle]").dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await new Promise(r=>setTimeout(r,60));
  });
  await raf(page); await page.waitForTimeout(80);
  const s1=await page.evaluate(()=>({
    vm:localStorage.getItem("cb.app:filer:viewMode"),
    sb:localStorage.getItem("cb.app:filer:sidebar"),
  }));
  check("session 1 persisted viewMode=list", s1.vm==="list", "viewMode="+s1.vm);
  check("session 1 persisted sidebar=0", s1.sb==="0", "sidebar="+s1.sb);

  // RELOAD → fresh boot + compartment; relaunch Filer
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(900);
  const s2=await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("filer");
    for(let i=0;i<12;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,200));
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    return {
      hasTable:!!root.querySelector("table"),
      listActive:!!root.querySelector('[data-view="list"][data-active]'),
      hasTree:!!root.querySelector("[data-tree]"),
      sidebarActive:!!root.querySelector("[data-sidebar-toggle][data-active]"),
    };
  });
  console.log("after reload:",JSON.stringify(s2));
  check("reload restored LIST view (table renders + toggle active)", s2.hasTable && s2.listActive);
  check("reload restored HIDDEN sidebar (no tree, toggle not active)", !s2.hasTree && !s2.sidebarActive);

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
