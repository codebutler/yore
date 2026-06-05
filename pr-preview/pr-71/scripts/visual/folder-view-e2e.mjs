// FolderView e2e (run: `bun scripts/visual/folder-view-e2e.mjs`).
// Verifies the reactive icon-grid body: lists /Home, click selects (data-selected),
// dblclick a folder navigates (path signal → re-list + re-subscribe), and a
// host-side vfs.mkdir live-updates the grid via vfs.subscribe.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8762, BASE = `http://localhost:${PORT}`;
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

  // --- 0. seed /Home (boot inits an empty VFS; no default folders yet) -----
  const seed=await page.evaluate(async()=>{
    const vfs=globalThis.__pcBoot.vfs;
    for(const d of ["Documents","Library","Pictures"]) { try{ await vfs.mkdir("/Home/"+d); }catch{} }
    try{ await vfs.write("/Home/readme.txt",{type:"note",body:"hi"}); }catch{}
    const e=await vfs.list("/Home");
    return {count:e.length, names:e.map(x=>x.name)};
  });
  console.log("seeded /Home:",JSON.stringify(seed.names));
  check("seed: /Home is live + writable", seed.count>=3, "count="+seed.count);

  // --- 1. list /Home -------------------------------------------------------
  const r1=await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("folder-probe");
    for(let i=0;i<10;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,120));
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const tiles=[...root.querySelectorAll("[data-path]")];
    return {
      count:tiles.length,
      names:tiles.map(t=>t.textContent),
      types:tiles.map(t=>t.getAttribute("data-type")),
      hasFolder:tiles.some(t=>t.getAttribute("data-type")==="folder"),
    };
  });
  console.log("home listing:",JSON.stringify(r1.names));
  check("lists /Home (tiles rendered)", r1.count>0, "count="+r1.count);
  check("at least one folder tile", r1.hasFolder);

  // --- 2. click selects (data-selected stamped) ----------------------------
  const r2=await page.evaluate(async()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const tile=root.querySelector("[data-path]");
    tile.dispatchEvent(new MouseEvent("click",{bubbles:true}));
    await new Promise(r=>requestAnimationFrame(r));await new Promise(r=>setTimeout(r,30));
    const sel=[...root.querySelectorAll("[data-selected]")];
    return {selCount:sel.length, selPath: sel[0]?.getAttribute("data-path")};
  });
  check("click stamps data-selected on exactly one tile", r2.selCount===1, "selCount="+r2.selCount);

  // --- 3. dblclick a folder navigates (path signal → re-list) --------------
  const r3=await page.evaluate(async()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const folder=[...root.querySelectorAll("[data-path]")].find(t=>t.getAttribute("data-type")==="folder");
    const targetPath=folder.getAttribute("data-path");
    folder.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
    for(let i=0;i<8;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,120));
    const tiles=[...root.querySelectorAll("[data-path]")];
    // every visible tile should now be UNDER the navigated folder
    return {targetPath, allUnder: tiles.every(t=>t.getAttribute("data-path").startsWith(targetPath+"/")) || tiles.length===0, count:tiles.length};
  });
  console.log("navigated into:",r3.targetPath,"→",r3.count,"entries");
  check("dblclick folder re-lists that folder", r3.allUnder, "target="+r3.targetPath);

  // --- 4. vfs.subscribe live update (host mkdir → new tile reactively) -----
  const r4=await page.evaluate(async(targetPath)=>{
    const vfs=globalThis.__pcBoot.vfs;
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const before=root.querySelectorAll("[data-path]").length;
    const newPath=targetPath+"/__probe_live_"+before;
    let made=false;
    try{ await vfs.mkdir(newPath); made=true; }catch(e){ return {error:String(e)}; }
    for(let i=0;i<10;i++)await new Promise(r=>requestAnimationFrame(r));
    await new Promise(r=>setTimeout(r,150));
    const tiles=[...root.querySelectorAll("[data-path]")];
    const appeared=tiles.some(t=>t.getAttribute("data-path")===newPath);
    // tidy up
    try{ await vfs.moveToTrash(newPath); }catch{}
    return {made, before, after:tiles.length, appeared, newPath};
  }, r3.targetPath);
  if(r4.error){ check("vfs.subscribe live update", false, r4.error); }
  else {
    console.log("live update:",JSON.stringify({before:r4.before,after:r4.after}));
    check("vfs.subscribe re-lists on host mkdir (new tile appears)", r4.appeared, "before="+r4.before+" after="+r4.after);
  }

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","folder-view-e2e.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
