// PathBar e2e (run: `bun scripts/visual/path-bar-e2e.mjs`).
// Drives the folder-probe mini-Filer's PathBar: crumbs reflect navigation,
// Up/Back work + disabled-state tracks history, crumb clicks navigate, and the
// pencil toggles a type-a-path field (Enter commits a valid folder, rejects junk).
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8765, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
const raf=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:900,height:600}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  // seed a nested folder so we can navigate 2 levels deep
  await page.evaluate(async()=>{
    const vfs=globalThis.__pcBoot.vfs;
    try{ await vfs.mkdir("/Home/Documents"); }catch{}
    try{ await vfs.mkdir("/Home/Documents/Reports"); }catch{}
    await globalThis.__pcBoot.launchApp("folder-probe");
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(150);

  const snap=()=>page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const crumbs=[...root.querySelectorAll("[data-pathbar-crumb]")].map(c=>({label:c.textContent,path:c.getAttribute("data-pathbar-crumb"),current:c.hasAttribute("data-current")}));
    const nav={};
    for(const b of root.querySelectorAll("[data-pathbar-nav]")) nav[b.getAttribute("data-pathbar-nav")]=!b.hasAttribute("aria-disabled");
    return {crumbs, nav};
  });

  // --- 1. initial crumbs at /Home ------------------------------------------
  let s=await snap();
  console.log("crumbs@/Home:",JSON.stringify(s.crumbs.map(c=>c.label)));
  check("crumbs show / + Home", s.crumbs.length===2 && s.crumbs[0].path==="/" && s.crumbs[1].path==="/Home");
  check("Home is the current crumb", !!s.crumbs[1].current);
  check("Up enabled at /Home", s.nav.up===true);
  check("Back disabled at history start", s.nav.back===false);

  // --- 2. navigate into Documents (dblclick tile) → crumbs grow ------------
  await page.evaluate(async()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const t=[...root.querySelectorAll("[data-path]")].find(x=>x.getAttribute("data-path")==="/Home/Documents");
    t.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await snap();
  console.log("crumbs@Documents:",JSON.stringify(s.crumbs.map(c=>c.label)));
  check("crumbs grew to / Home Documents", s.crumbs.length===3 && s.crumbs[2].path==="/Home/Documents" && s.crumbs[2].current);
  check("Back now enabled", s.nav.back===true);

  // --- 3. click the 'Home' crumb → navigate up to /Home --------------------
  await page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    root.querySelector('[data-pathbar-crumb="/Home"]').dispatchEvent(new MouseEvent("click",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await snap();
  // crumb click pushes a NEW history entry (browser-style), so we're at the end:
  // forward disabled, back enabled (Back → /Home/Documents, verified next).
  check("crumb click navigated to /Home", s.crumbs.length===2 && s.crumbs[1].current && s.nav.back===true && s.nav.forward===false);

  // --- 4. Back button → returns to /Home/Documents -------------------------
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector('[data-pathbar-nav="back"]').dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await snap();
  check("Back returned to /Home/Documents", s.crumbs.length===3 && s.crumbs[2].path==="/Home/Documents");

  // --- 5. pencil → type-a-path; Enter to a VALID folder navigates ----------
  const r5=await page.evaluate(async()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    root.querySelector("[data-pathbar-edit]").dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,40));
    const input=root.querySelector("[data-pathbar-input]");
    if(!input) return {noInput:true};
    input.value="/Home/Documents/Reports";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,120));
    const crumbs=[...root.querySelectorAll("[data-pathbar-crumb]")].map(c=>c.getAttribute("data-pathbar-crumb"));
    return {crumbs, stillEditing:!!root.querySelector("[data-pathbar-input]")};
  });
  check("pencil opened a text field", !r5.noInput);
  check("Enter on a valid path navigated", !r5.noInput && r5.crumbs.includes("/Home/Documents/Reports") && !r5.stillEditing, JSON.stringify(r5.crumbs));

  // --- 6. junk path is rejected (field stays open) -------------------------
  const r6=await page.evaluate(async()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    root.querySelector("[data-pathbar-edit]").dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,40));
    const input=root.querySelector("[data-pathbar-input]");
    if(!input) return {noInput:true};
    input.value="/Home/Nope/DoesNotExist";
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,120));
    return {stillEditing:!!root.querySelector("[data-pathbar-input]"), crumbs:[...root.querySelectorAll("[data-pathbar-crumb]")].map(c=>c.getAttribute("data-pathbar-crumb"))};
  });
  check("junk path rejected (field stays open, no nav)", !r6.noInput && r6.stillEditing===true, JSON.stringify(r6));

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","path-bar-e2e.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
