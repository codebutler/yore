// Window-handle e2e (run: `bun scripts/visual/window-handle-e2e.mjs`). Verifies
// the Stage-1 refactor — the WM now drives each window through its WindowHandle
// (not a keyed WindowingHost service) — preserves BEHAVIOR exactly: titlebar drag
// (the shared hit-test), maximize/un-maximize (handle.applyGeometry/readGeometry/
// setBoxShadow/setGripVisible), minimize→taskbar→restore (handle.minimize/restore),
// activate/data-active focus (handle.setActive), and close (handle.remove). Real
// page.mouse input only (never dispatchEvent). Filer carries full chrome; a freshly
// launched (on-top) Calc is the 2nd window for the focus check. Own server + chromium.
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

// Walk document + every open shadow root, returning each window frame's live
// state + chrome-button / titlebar rects (viewport coords for page.mouse).
const WALKER = `(() => {
  const out = []; const seen = new Set();
  const walk = (root) => {
    for (const f of root.querySelectorAll('[data-wm-key]')) {
      if (seen.has(f)) continue; seen.add(f);
      const r = f.getBoundingClientRect();
      const br = (k) => { const b = f.querySelector('[data-chrome="'+k+'"]'); if(!b) return null; const x=b.getBoundingClientRect(); return {cx:x.x+x.width/2, cy:x.y+x.height/2}; };
      const tb = f.querySelector('[data-wm-drag]'); const t = (tb||f).getBoundingClientRect();
      out.push({
        key: f.getAttribute('data-wm-key'), app: f.getAttribute('data-app'),
        left: parseFloat(f.style.left)||0, top: parseFloat(f.style.top)||0,
        width: r.width, display: f.style.display, active: f.hasAttribute('data-active'),
        btns: [...f.querySelectorAll('[data-chrome]')].map(b=>b.getAttribute('data-chrome')),
        tbcx: t.x + t.width/2, tbcy: t.y + t.height/2,
        close: br('close'), minimize: br('minimize'), maximize: br('maximize'),
      });
    }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
  };
  walk(document);
  return out;
})()`;
const taskBtnCenter = (key) => `(() => {
  const KEY = ${JSON.stringify(key)};
  const find = (root) => {
    const b = root.querySelector('[data-task-button="' + KEY + '"]');
    if (b) { const r=b.getBoundingClientRect(); return {cx:r.x+r.width/2, cy:r.y+r.height/2}; }
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot){ const f=find(el.shadowRoot); if(f) return f; }
    return null;
  };
  return find(document);
})()`;

try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:1000,height:700}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html?user=test`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html?user=test`,{waitUntil:"networkidle"});await page.waitForTimeout(900);
  const F = (frames, app) => frames.find(f=>(f.app||"").toLowerCase()===app) || null;

  // ── Filer carries full chrome — exercise every per-window handle op on it ──
  await page.evaluate(async()=>{ await globalThis.__pcBoot.launchApp("filer"); });
  await page.waitForTimeout(700);
  let frames = await page.evaluate(WALKER);
  let filer = F(frames,"filer");
  check("Filer window realized", !!filer, `frames: ${frames.map(f=>f.app).join(",")}`);
  check("Filer chrome has close+minimize+maximize", filer && ["close","minimize","maximize"].every(k=>filer.btns.includes(k)), filer?`btns=${filer.btns}`:"");

  // drag (shared hit-test → applyGeometry on the el)
  const b0 = filer;
  await page.mouse.move(b0.tbcx, b0.tbcy); await page.mouse.down();
  await page.mouse.move(b0.tbcx+80, b0.tbcy+90, {steps:6}); await page.mouse.up();
  await page.waitForTimeout(90); frames = await page.evaluate(WALKER); filer = F(frames,"filer");
  check("titlebar drag moved Filer ~+80/+90",
    Math.abs((filer.left-b0.left)-80)<10 && Math.abs((filer.top-b0.top)-90)<10,
    `Δ=${(filer.left-b0.left).toFixed(0)}/${(filer.top-b0.top).toFixed(0)}`);

  // maximize → fills viewport width; un-maximize → restores
  await page.mouse.click(filer.maximize.cx, filer.maximize.cy); await page.waitForTimeout(140);
  frames = await page.evaluate(WALKER); filer = F(frames,"filer");
  check("maximize fills viewport width (handle.applyGeometry)", filer.width>=980, `width=${filer.width.toFixed(0)}`);
  await page.mouse.click(filer.maximize.cx, filer.maximize.cy); await page.waitForTimeout(140);
  frames = await page.evaluate(WALKER); filer = F(frames,"filer");
  check("un-maximize restores sub-viewport width", filer.width<980, `width=${filer.width.toFixed(0)}`);

  // minimize → display:none; restore via taskbar → shown
  await page.mouse.click(filer.minimize.cx, filer.minimize.cy); await page.waitForTimeout(420);
  frames = await page.evaluate(WALKER); filer = F(frames,"filer");
  check("minimize hides Filer (handle.minimizeToTaskbar)", filer.display==="none", `display=${JSON.stringify(filer.display)}`);
  const tb = await page.evaluate(taskBtnCenter("filer"));
  if (tb) { await page.mouse.click(tb.cx, tb.cy); await page.waitForTimeout(420); }
  frames = await page.evaluate(WALKER); filer = F(frames,"filer");
  check("restore from taskbar re-shows Filer (handle.restoreFromTaskbar)", filer.display!=="none", `display=${JSON.stringify(filer.display)} taskBtn=${!!tb}`);

  // ── focus: data-active follows focus across two windows (handle.setActive) ──
  // Calc launches ON TOP (mount activates it) → grab its titlebar + drag it clear
  // of Filer so both titlebars are exposed for unambiguous focus clicks.
  await page.evaluate(async()=>{ await globalThis.__pcBoot.launchApp("calc"); });
  await page.waitForTimeout(400);
  frames = await page.evaluate(WALKER); let calc = F(frames,"calc");
  check("Calc (2nd window) realized + active on launch", !!calc && calc.active===true, calc?`active=${calc.active}`:"");
  await page.mouse.move(calc.tbcx, calc.tbcy); await page.mouse.down();
  await page.mouse.move(740, 470, {steps:6}); await page.mouse.up();
  await page.waitForTimeout(90); frames = await page.evaluate(WALKER); calc=F(frames,"calc"); filer=F(frames,"filer");
  await page.mouse.click(filer.tbcx, filer.tbcy); await page.waitForTimeout(90);
  frames = await page.evaluate(WALKER); calc=F(frames,"calc"); filer=F(frames,"filer");
  check("clicking Filer activates it, Calc dims", filer.active===true && calc.active===false, `filer=${filer.active} calc=${calc.active}`);
  await page.mouse.click(calc.tbcx, calc.tbcy); await page.waitForTimeout(90);
  frames = await page.evaluate(WALKER); calc=F(frames,"calc"); filer=F(frames,"filer");
  check("focus moves back: Calc active, Filer dims", calc.active===true && filer.active===false, `filer=${filer.active} calc=${calc.active}`);

  // ── close removes the frame (handle.remove via the close fade) ─────────────
  // v1: an INACTIVE window's chrome buttons are pointer-events:none, so a click
  // there only ACTIVATES it (no button press). Activate Filer first, then close —
  // the real two-step interaction for a background window.
  await page.mouse.click(filer.tbcx, filer.tbcy); await page.waitForTimeout(90);
  frames = await page.evaluate(WALKER); filer = F(frames,"filer");
  check("Filer re-activated before close (inactive-window buttons are inert)", filer.active===true);
  await page.mouse.click(filer.close.cx, filer.close.cy); await page.waitForTimeout(700);
  frames = await page.evaluate(WALKER);
  check("close removes the Filer frame", !F(frames,"filer"), `remaining: ${frames.map(f=>f.app).join(",")}`);
  check("Calc survives the close (focus handed back)", !!F(frames,"calc"));

  check("no console / page errors during window ops", errs.length===0, errs.slice(0,3).join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","window-handle-e2e.png")});
  console.log("screenshot: scripts/visual/window-handle-e2e.png");
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
console.log(exitCode===0?"\nALL PASS":"\nFAILURES ABOVE");
process.exit(exitCode);
