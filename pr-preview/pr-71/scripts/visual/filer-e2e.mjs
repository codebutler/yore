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
    await globalThis.__pcBoot.launchApp("filer");
    // dialog helpers (the dialog mounts in its OWN body-level host shadow)
    globalThis.__dlg=()=>[...document.body.children].map(d=>d.shadowRoot).filter(Boolean).find(sr=>sr.querySelector("[data-modal]"));
    globalThis.__dbtn=(label)=>{const d=globalThis.__dlg();return d?[...d.querySelectorAll('[role="button"]')].find(b=>b.textContent.trim()===label):null;};
    globalThis.__menuitem=(label)=>[...document.querySelectorAll('[role="menuitem"]')].find(m=>m.textContent.trim()===label);
  });
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(150);

  const read=()=>page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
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

  // --- 2. navigate into the WRITABLE /Home (filer opens at the read-only /) -
  await page.locator('[data-folder-view] [data-path="/Home"]').dblclick();
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(150);
  s=await read();
  check("dblclick /Home navigates into the writable root", s.crumbs.includes("/Home"), JSON.stringify(s.crumbs));

  // --- 2b. selecting a tile updates the status -----------------------------
  await page.locator("[data-folder-view] [data-path]").first().click();
  await raf(page); await page.waitForTimeout(40);
  s=await read();
  check("status reflects selection", /, 1 selected$/.test(s.status||""), "status="+JSON.stringify(s.status));

  // --- 3. New Folder via the background context menu → prompt dialog -------
  // FULLY REAL events: the context menu opens on a real right-click and its rows
  // activate on pointerdown, so a synthetic MouseEvent("contextmenu"/"click") is a
  // no-op (the dispatchEvent false-green the menu collapse exposed).
  const before=(await read()).tiles;
  const fvBox=await page.locator("[data-folder-view]").boundingBox();
  await page.mouse.click(fvBox.x+fvBox.width-30, fvBox.y+fvBox.height-30, {button:"right"});
  await page.waitForTimeout(180);
  check("background context menu offers New Folder (writable /Home)", await page.getByRole("menuitem",{name:"New Folder"}).isVisible().catch(()=>false));
  await page.getByRole("menuitem",{name:"New Folder"}).click();
  await page.waitForTimeout(220);
  await page.locator("input").last().fill("My New Folder");
  await page.getByRole("button",{name:"OK"}).click().catch(async()=>{await page.keyboard.press("Enter");});
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(250);
  s=await read();
  const hasNamed=await page.evaluate(()=>[...globalThis.__pcBoot.winRoot("[data-folder-view]").querySelectorAll("[data-path]")].some(t=>(t.textContent||"").includes("My New Folder")));
  check("New Folder created with the typed name (count grew)", s.tiles===before+1 && hasNamed, `before=${before} after=${s.tiles} named=${hasNamed}`);

  // --- 4. Move to Trash via the entry menu → confirm dialog ----------------
  const beforeTrash=(await read()).tiles;
  await page.locator('[data-folder-view] [data-path]').filter({hasText:"My New Folder"}).first().click({button:"right"});
  await page.waitForTimeout(180);
  check("entry menu offers Move to Trash", await page.getByRole("menuitem",{name:"Move to Trash"}).isVisible().catch(()=>false));
  await page.getByRole("menuitem",{name:"Move to Trash"}).click();
  await page.waitForTimeout(220);
  check("Move to Trash opens a confirm dialog", await page.evaluate(()=>!!globalThis.__dlg()));
  await page.getByRole("button",{name:"Move to Trash"}).click();
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(250);
  s=await read();
  const gone=await page.evaluate(()=>![...globalThis.__pcBoot.winRoot("[data-folder-view]").querySelectorAll("[data-path]")].some(t=>(t.textContent||"").includes("My New Folder")));
  check("confirmed Move to Trash removes the entry (count shrank)", s.tiles===beforeTrash-1 && gone, `before=${beforeTrash} after=${s.tiles} gone=${gone}`);

  // --- 5. navigate into Documents via dblclick -----------------------------
  await page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const t=[...root.querySelectorAll("[data-path]")].find(x=>x.getAttribute("data-path")==="/Home/Documents");
    t.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await read();
  check("navigated into /Home/Documents (crumbs)", s.crumbs.includes("/Home/Documents"), JSON.stringify(s.crumbs));

  // --- 6. view toggle: switch to LIST mode → a <table> renders -------------
  // back to /Home first (Documents is empty)
  await page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    root.querySelector('[data-pathbar-crumb="/Home"]').dispatchEvent(new MouseEvent("click",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  const before6=await page.evaluate(()=>({hasTable:!!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("table"), hasGrid:!!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-folder-view] [data-path]")}));
  check("icons mode: grid tiles, no table", !before6.hasTable && before6.hasGrid);
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector('[data-view="list"]').dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<8;i++)await raf(page); await page.waitForTimeout(150);
  const list=await page.evaluate(()=>{
    const root=globalThis.__pcBoot.winRoot("[data-folder-view]");
    const headers=[...root.querySelectorAll("thead th")].map(th=>th.querySelector("span")?.textContent||th.textContent);
    const rows=root.querySelectorAll("tbody tr").length;
    return {hasTable:!!root.querySelector("table"), headers, rows, noGrid:!root.querySelector("[data-path]")};
  });
  console.log("list mode:",JSON.stringify(list));
  check("list mode renders a <table> with Name/Kind/Size/Modified", list.hasTable && JSON.stringify(list.headers)===JSON.stringify(["Name","Kind","Size","Modified"]), JSON.stringify(list.headers));
  check("list mode shows the folder rows", list.rows>0, "rows="+list.rows);

  // dblclick a row that's a folder → navigates (Documents)
  await page.evaluate(()=>{
    const rows=[...globalThis.__pcBoot.winRoot("[data-folder-view]").querySelectorAll("tbody tr")];
    const r=rows.find(tr=>/Documents/.test(tr.textContent||""));
    r.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));
  });
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await read();
  check("list-mode row dblclick navigates", s.crumbs.includes("/Home/Documents"), JSON.stringify(s.crumbs));

  // --- 7. tree sidebar: present, lazy-loaded, navigates, toggles -----------
  let tree=await page.evaluate(()=>({
    hasTree:!!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-tree]"),
    nodes:[...globalThis.__pcBoot.winRoot("[data-folder-view]").querySelectorAll("[data-node-id]")].map(n=>n.getAttribute("data-node-id")),
  }));
  console.log("tree nodes:",JSON.stringify(tree.nodes));
  check("sidebar tree present (PC root + /Home)", tree.hasTree && tree.nodes.includes("/") && tree.nodes.includes("/Home"), JSON.stringify(tree.nodes));
  check("tree lazy-loaded /Home's subfolders (reveal of current path)", tree.nodes.includes("/Home/Documents"));
  // click the /Home tree row → navigate up to /Home
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector('[data-node-id="/Home"]').dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  s=await read();
  check("tree node click navigates", s.crumbs.length===2 && s.crumbs[1]==="/Home", JSON.stringify(s.crumbs));
  // toggle the sidebar off then on
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-sidebar-toggle]").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(60);
  check("sidebar toggle hides the tree", await page.evaluate(()=>!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-tree]")));
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-sidebar-toggle]").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(60);
  check("sidebar toggle shows the tree again", await page.evaluate(()=>!!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-tree]")));

  // --- 8. Find: recursive name search → results in the folder-view ---------
  // switch to icons mode + seed a nested file so the match is NOT a top-level entry
  await page.evaluate(async()=>{
    globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector('[data-view="icons"]').dispatchEvent(new MouseEvent("click",{bubbles:true}));
    try{ await globalThis.__pcBoot.vfs.write("/Home/Documents/findme_xyz.txt",{type:"note",body:"x"}); }catch{}
  });
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(60);
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-find-toggle]").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<4;i++)await raf(page); await page.waitForTimeout(80);
  check("find bar opens", await page.evaluate(()=>!!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-find-bar]") && !!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-find-input]")));
  await page.evaluate(()=>{
    const input=globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-find-input]");
    input.value="findme_xyz"; input.dispatchEvent(new Event("input",{bubbles:true}));
  });
  for(let i=0;i<12;i++)await raf(page); await page.waitForTimeout(300);
  const found=await page.evaluate(()=>[...globalThis.__pcBoot.winRoot("[data-folder-view]").querySelectorAll("[data-path]")].map(t=>t.getAttribute("data-path")));
  console.log("find results:",JSON.stringify(found));
  check("find returns the recursively-nested match", found.includes("/Home/Documents/findme_xyz.txt"), JSON.stringify(found));
  check("find filtered to matches only", found.length>0 && found.every(p=>/findme_xyz/i.test(p)));
  // close find → back to the /Home listing
  await page.evaluate(()=>globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-find-close]").dispatchEvent(new MouseEvent("click",{bubbles:true})));
  for(let i=0;i<6;i++)await raf(page); await page.waitForTimeout(120);
  const afterClose=await page.evaluate(()=>({
    barGone:!globalThis.__pcBoot.winRoot("[data-folder-view]").querySelector("[data-find-bar]"),
    paths:[...globalThis.__pcBoot.winRoot("[data-folder-view]").querySelectorAll("[data-path]")].map(t=>t.getAttribute("data-path")),
  }));
  check("closing find restores the /Home listing", afterClose.barGone && afterClose.paths.includes("/Home/Documents") && !afterClose.paths.includes("/Home/Documents/findme_xyz.txt"), JSON.stringify(afterClose));

  check("no console/page errors", errs.length===0, errs.join(" | "));
  await page.screenshot({path:join(REPO,"scripts","visual","filer-v2.png")});
  await browser.close();
}catch(e){console.error("err:",e);exitCode=1;}finally{server.kill();}
if(checks.some(c=>!c))exitCode=1;
process.exit(exitCode);
