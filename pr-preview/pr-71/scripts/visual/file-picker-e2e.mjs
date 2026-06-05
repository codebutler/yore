// pc-os/files pickPath e2e (run: `bun scripts/visual/file-picker-e2e.mjs`).
// Drives the picker-probe through the SES module map: open the picker (a modal
// dialog with PathBar + FolderView), navigate into a folder, select a file, Open
// → resolves that path; Cancel → null.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8780, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
const raf=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:900,height:640}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  await page.evaluate(async()=>{
    const vfs=globalThis.__pcBoot.vfs;
    try{ await vfs.mkdir("/Home/Documents"); }catch{}
    try{ await vfs.write("/Home/Documents/pick-me.txt",{type:"note",body:"x"}); }catch{}
    await globalThis.__pcBoot.launchApp("picker-probe");
    // probe launches first → it is the first body-level [data-window-body]; the
    // picker dialog mounts after, so winRoot still resolves the probe window.
    globalThis.__pbtn=(label)=>[...globalThis.__pcBoot.winRoot("[data-window-body]").querySelectorAll('[role="button"]')].find(b=>b.textContent.trim()===label);
    globalThis.__dlg=()=>[...document.body.children].map(d=>d.shadowRoot).filter(Boolean).find(sr=>sr.querySelector("[data-modal]"));
    globalThis.__dbtn=(label)=>{const d=globalThis.__dlg();return d?[...d.querySelectorAll('[role="button"]')].find(b=>b.textContent.trim()===label):null;};
    globalThis.__result=()=>{const t=[...globalThis.__pcBoot.winRoot("[data-window-body]").querySelectorAll("*")].find(e=>/^picked: /.test(e.textContent||"")&&e.children.length===0);return t?t.textContent:null;};
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);

  // --- 1. open the picker → a modal dialog with a folder view --------------
  await page.evaluate(()=>globalThis.__pbtn("Open…").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(200);
  const up=await page.evaluate(()=>{
    const d=globalThis.__dlg();
    return { hasDialog:!!d, hasFolderView:!!(d&&d.querySelector("[data-folder-view]")), hasPathBar:!!(d&&d.querySelector("[data-pathbar-crumb]")), hasOpen:!!globalThis.__dbtn("Open") };
  });
  check("picker opens a modal dialog", up.hasDialog);
  check("picker has a PathBar + FolderView", up.hasFolderView && up.hasPathBar);
  check("picker has an Open button", up.hasOpen);

  // --- 2. navigate into /Home/Documents (dblclick) -------------------------
  await page.evaluate(()=>{
    const d=globalThis.__dlg();
    const t=[...d.querySelectorAll("[data-path]")].find(x=>x.getAttribute("data-path")==="/Home/Documents");
    t.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(150);
  const inDocs=await page.evaluate(()=>[...globalThis.__dlg().querySelectorAll("[data-path]")].map(t=>t.getAttribute("data-path")));
  console.log("picker @Documents:",JSON.stringify(inDocs));
  check("picker navigated into /Home/Documents", inDocs.includes("/Home/Documents/pick-me.txt"), JSON.stringify(inDocs));

  // --- 3. select the file + Open → resolves that path ----------------------
  await page.evaluate(()=>{
    const d=globalThis.__dlg();
    d.querySelector('[data-path="/Home/Documents/pick-me.txt"]').dispatchEvent(new MouseEvent("click",{bubbles:true}));
  });
  await raf(page); await page.waitForTimeout(60);
  await page.evaluate(()=>globalThis.__dbtn("Open").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(150);
  let r=await page.evaluate(()=>globalThis.__result());
  check("Open resolves the selected path", r==="picked: /Home/Documents/pick-me.txt", r);

  // --- 4. open again + Cancel → null ---------------------------------------
  await page.evaluate(()=>globalThis.__pbtn("Open…").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(180);
  await page.evaluate(()=>globalThis.__dbtn("Cancel").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  r=await page.evaluate(()=>globalThis.__result());
  check("Cancel resolves null", r==="picked: null", r);

  check("no console/page errors", errs.length===0, errs.join(" | "));
  // leave a picker open for the screenshot
  await page.evaluate(()=>globalThis.__pbtn("Open…").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  await page.waitForTimeout(250);
  await page.screenshot({path:join(REPO,"scripts","visual","file-picker-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
