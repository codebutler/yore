// Table e2e (run: `bun scripts/visual/table-e2e.mjs`).
// Verifies the declarative data grid: renders a real <table> (3 headers, 5 rows),
// click-to-sort cycles asc → desc → unsorted with a chevron indicator, and a
// row click stamps [data-selected].
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8773, BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer(){for(let i=0;i<50;i++){try{if((await fetch(`${BASE}/index.html`)).ok)return;}catch{}await new Promise(r=>setTimeout(r,100));}throw new Error("no server");}
const checks=[]; const check=(n,ok,d)=>{checks.push(ok);console.log(`${ok?"PASS":"FAIL"}  ${n}${d?"  — "+d:""}`);};
const raf=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
let exitCode=0;
try{
  await waitForServer();
  const browser=await chromium.launch({args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:900,height:600}});
  const errs=[]; page.on("console",m=>{if(m.type()==="error")errs.push(m.text());}); page.on("pageerror",e=>errs.push("PE:"+e.message));
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`,{waitUntil:"networkidle"});await page.waitForTimeout(800);

  await page.evaluate(async()=>{
    await globalThis.__pcBoot.launchApp("table-probe");
    globalThis.__hdr=(label)=>[...globalThis.__pcBoot.winRoot("table").querySelectorAll("thead th")].find(th=>th.textContent.replace(/\s+$/,"").startsWith(label));
  });
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(150);

  const read=()=>page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("table");
    const headers=[...root.querySelectorAll("thead th")].map(th=>th.querySelector("span")?.textContent||th.textContent);
    const rows=[...root.querySelectorAll("tbody tr")];
    const names=rows.map(tr=>tr.querySelector("td")?.textContent);
    const activeTh=[...root.querySelectorAll("thead th")].find(th=>th.querySelectorAll("span").length>=2);
    const selected=rows.map(tr=>tr.hasAttribute("data-selected"));
    return {headers, names, rowCount:rows.length, sortedCol: activeTh?activeTh.textContent.replace(/\s+$/,""):null, selected};
  });

  // --- 1. renders a real table -------------------------------------------
  let s=await read();
  console.log("initial:",JSON.stringify(s.names));
  check("renders <table> with 3 headers", eq(s.headers,["Name","Kind","Size"]), JSON.stringify(s.headers));
  check("renders 5 data rows", s.rowCount===5, "rows="+s.rowCount);
  check("initial order is the data order (unsorted)", eq(s.names,["readme.txt","Budget","Photos","app.log","Design"]), JSON.stringify(s.names));
  check("no sort indicator initially", s.sortedCol===null);

  // --- 2. click Name → asc -----------------------------------------------
  await page.evaluate(()=>globalThis.__hdr("Name").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(50);
  s=await read();
  check("Name asc sorts case-insensitively", eq(s.names,["app.log","Budget","Design","Photos","readme.txt"]), JSON.stringify(s.names));
  check("Name shows a sort indicator", s.sortedCol==="Name", "active="+s.sortedCol);

  // --- 3. click Name → desc ----------------------------------------------
  await page.evaluate(()=>globalThis.__hdr("Name").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(50);
  s=await read();
  check("Name desc reverses", eq(s.names,["readme.txt","Photos","Design","Budget","app.log"]), JSON.stringify(s.names));

  // --- 4. click Name → unsorted (3-state) --------------------------------
  await page.evaluate(()=>globalThis.__hdr("Name").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(50);
  s=await read();
  check("3rd click clears sort (back to data order)", eq(s.names,["readme.txt","Budget","Photos","app.log","Design"]) && s.sortedCol===null, JSON.stringify({names:s.names,active:s.sortedCol}));

  // --- 5. click Size → numeric asc (right-aligned, custom cell) ----------
  await page.evaluate(()=>globalThis.__hdr("Size").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(50);
  s=await read();
  check("Size asc sorts numerically (stable ties)", eq(s.names,["Photos","Design","app.log","readme.txt","Budget"]), JSON.stringify(s.names));

  // --- 6. row click selects (data-selected) ------------------------------
  await page.evaluate(()=>{
    const rows=[...globalThis.__pcBoot.winRoot("table").querySelectorAll("tbody tr")];
    rows[2].dispatchEvent(new MouseEvent("click",{bubbles:true}));
  });
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(50);
  s=await read();
  check("row click stamps data-selected on exactly that row", s.selected.filter(Boolean).length===1 && s.selected[2]===true, JSON.stringify(s.selected));

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","table-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
