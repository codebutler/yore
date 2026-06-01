// Filer (v2) e2e (run: `bun scripts/visual/filer-e2e.mjs`).
// The real Phase-2 app: PathBar + FolderView + Statusbar compose into a window.
// Verifies status count, selection count, the New Folder context-menu action
// (mkdir → subscribe re-lists), and folder navigation through the path bar.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8767, BASE = `http://localhost:${PORT}`;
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

  await page.evaluate(async()=>{
    const vfs=globalThis.__pcBoot.vfs;
    try{ await vfs.mkdir("/Home/Documents"); }catch{}
    globalThis.__h=await globalThis.__pcBoot.launchApp("filer");
  });
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(150);

  const read=()=>page.evaluate(()=>{
    const root=globalThis.__h.shadowRoot;
    const status=root.querySelector("[data-statusbar]");
    return {
      status: status?status.textContent:null,
      tiles: root.querySelectorAll("[data-path]").length,
      crumbs:[...root.querySelectorAll("[data-pathbar-crumb]")].map(c=>c.getAttribute("data-pathbar-crumb")),
    };
  });

  // --- 1. window + status count --------------------------------------------
  let s=await read();
  console.log("filer@/Home:",JSON.stringify(s));
  check("filer window mounted with tiles", s.tiles>0, "tiles="+s.tiles);
  check("statusbar shows item count", /^\d+ items?$/.test(s.status||""), "status="+JSON.stringify(s.status));
  check("count matches tile count", s.status===`${s.tiles} item${s.tiles===1?"":"s"}`);

  // --- 2. selecting a tile updates the status ------------------------------
  await page.evaluate(()=>{
    const root=globalThis.__h.shadowRoot;
    root.querySelector("[data-path]").dispatchEvent(new MouseEvent("click",{bubbles:true}));
  });
  await raf(page); await page.waitForTimeout(40);
  s=await read();
  check("status reflects selection", /, 1 selected$/.test(s.status||""), "status="+JSON.stringify(s.status));

  // --- 3. New Folder via the background context menu -----------------------
  const before=(await read()).tiles;
  await page.evaluate(()=>{
    const root=globalThis.__h.shadowRoot;
    const grid=root.querySelector("[data-folder-view]");
    const r=grid.getBoundingClientRect();
    grid.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:r.x+r.width-20,clientY:r.y+r.height-20}));
  });
  await raf(page); await page.waitForTimeout(80);
  const menu=await page.evaluate(()=>{
    const items=[...document.querySelectorAll('[role="menuitem"]')].map(m=>m.textContent.trim());
    return {items};
  });
  console.log("bg menu:",JSON.stringify(menu.items));
  check("background context menu offers New Folder", menu.items.includes("New Folder"));
  // click it
  const made=await page.evaluate(async()=>{
    const item=[...document.querySelectorAll('[role="menuitem"]')].find(m=>m.textContent.trim()==="New Folder");
    if(!item) return {noItem:true};
    item.dispatchEvent(new MouseEvent("click",{bubbles:true}));
    return {};
  });
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(180);
  s=await read();
  const hasUntitled=await page.evaluate(()=>[...globalThis.__h.shadowRoot.querySelectorAll("[data-path]")].some(t=>/untitled folder/i.test(t.textContent||"")));
  check("New Folder created (tile count grew)", s.tiles===before+1, `before=${before} after=${s.tiles}`);
  check("a new 'untitled folder' tile appeared", hasUntitled);

  // --- 4. navigate into Documents via dblclick -----------------------------
  await page.evaluate(()=>{
    const root=globalThis.__h.shadowRoot;
    const t=[...root.querySelectorAll("[data-path]")].find(x=>x.getAttribute("data-path")==="/Home/Documents");
    t.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await read();
  check("navigated into /Home/Documents (crumbs)", s.crumbs.includes("/Home/Documents"), JSON.stringify(s.crumbs));

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","filer-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
