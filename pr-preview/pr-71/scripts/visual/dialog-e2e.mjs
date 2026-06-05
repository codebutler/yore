// pc-os/dialog e2e (run: `bun scripts/visual/dialog-e2e.mjs`).
// Drives the dialog-probe through the SES module map: confirm OK → true, confirm
// Cancel → false, confirm Esc → false, prompt typed value, alert. Also asserts a
// modal backdrop dims the screen while a dialog is open. The probe app is the
// active window when each dialog opens, so the dialog is a SHEET (v1 parity:
// parented → `[data-sheet-dim]` over the parent; only a PARENTLESS dialog gets the
// desktop `[data-modal-scrim]`) — so the backdrop assertion accepts either.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8769, BASE = `http://localhost:${PORT}`;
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

  // expose probe-shadow + dialog-shadow helpers in the page
  await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("dialog-probe");
    // The probe launches first, so it is the first body-level [data-window-body];
    // a dialog/sheet mounts AFTER it, so winRoot still resolves the probe window.
    globalThis.__pbtn=(label)=>[...globalThis.__pcBoot.winRoot("[data-window-body]").querySelectorAll('[role="button"]')].find(b=>b.textContent.trim()===label);
    globalThis.__dlg=()=>[...document.body.children].map(d=>d.shadowRoot).filter(Boolean).find(sr=>sr.querySelector("[data-modal]"));
    globalThis.__dbtn=(label)=>{const d=globalThis.__dlg();return d?[...d.querySelectorAll('[role="button"]')].find(b=>b.textContent.trim()===label):null;};
    globalThis.__result=()=>{const t=[...globalThis.__pcBoot.winRoot("[data-window-body]").querySelectorAll("*")].find(e=>/^result: /.test(e.textContent||"")&&e.children.length===0);return t?t.textContent:null;};
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);

  // --- 1. confirm → OK = true + a scrim is present while open --------------
  await page.evaluate(()=>globalThis.__pbtn("Confirm").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(150);
  const open=await page.evaluate(()=>({hasDialog:!!globalThis.__dlg(), hasScrim:!!document.querySelector("[data-modal-scrim],[data-sheet-dim]"), ok:!!globalThis.__dbtn("OK"), cancel:!!globalThis.__dbtn("Cancel")}));
  check("confirm opens a modal dialog", open.hasDialog);
  check("modal backdrop (sheet dim / desktop scrim) present while open", open.hasScrim);
  check("dialog has OK + Cancel buttons", open.ok && open.cancel);
  await page.evaluate(()=>globalThis.__dbtn("OK").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  let r=await page.evaluate(()=>({result:globalThis.__result(), dialogGone:!globalThis.__dlg(), scrimGone:!document.querySelector("[data-modal-scrim],[data-sheet-dim]")}));
  check("confirm OK resolves true", r.result==="result: confirm=true", r.result);
  check("dialog + backdrop torn down after OK", r.dialogGone && r.scrimGone);

  // --- 2. confirm → Cancel = false -----------------------------------------
  await page.evaluate(()=>globalThis.__pbtn("Confirm").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(140);
  await page.evaluate(()=>globalThis.__dbtn("Cancel").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  r=await page.evaluate(()=>globalThis.__result());
  check("confirm Cancel resolves false", r==="result: confirm=false", r);

  // --- 3. confirm → Escape = false -----------------------------------------
  await page.evaluate(()=>globalThis.__pbtn("Confirm").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(140);
  await page.evaluate(()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  r=await page.evaluate(()=>({result:globalThis.__result(), gone:!globalThis.__dlg()}));
  check("Escape cancels (false) + closes", r.result==="result: confirm=false" && r.gone, JSON.stringify(r));

  // --- 4. prompt → typed value ---------------------------------------------
  await page.evaluate(()=>globalThis.__pbtn("Prompt").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(150);
  const typed=await page.evaluate(()=>{
    const d=globalThis.__dlg(); const input=d&&d.querySelector("input");
    if(!input) return {noInput:true};
    input.value="My Folder"; input.dispatchEvent(new Event("input",{bubbles:true}));
    globalThis.__dbtn("OK").dispatchEvent(new MouseEvent("click",{bubbles:true}));
    return {};
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  r=await page.evaluate(()=>globalThis.__result());
  check("prompt returns the typed (trimmed) value", r===`result: prompt="My Folder"`, r);

  // --- 5. alert → void, then 'alerted' -------------------------------------
  await page.evaluate(()=>globalThis.__pbtn("Alert").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(140);
  const alertOpen=await page.evaluate(()=>({ok:!!globalThis.__dbtn("OK"), cancel:!!globalThis.__dbtn("Cancel")}));
  check("alert has OK only (no Cancel)", alertOpen.ok && !alertOpen.cancel);
  await page.evaluate(()=>globalThis.__dbtn("OK").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  r=await page.evaluate(()=>globalThis.__result());
  check("alert resolves then probe updates", r==="result: alerted", r);

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.evaluate(()=>globalThis.__pbtn("Confirm").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  await page.waitForTimeout(200);
  await page.screenshot({path:join(REPO,"scripts","visual","dialog-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
