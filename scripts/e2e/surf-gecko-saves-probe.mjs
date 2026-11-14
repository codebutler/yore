#!/usr/bin/env node
import { z } from "zod";
import { geckoPointerSchema, geckoRectSchema } from "./lib/gecko-report-schemas.mjs";
const fileSchema = z.looseObject({
  bytes: z.array(z.number().int().min(0).max(255)),
  text: z.string(),
  size: z.number(),
});
// Native save dialogs through real guest input and the pinned agent-browser CLI.
// BASE POINTER OUTPUT [baseline]; GECKO_PROBE_ISO_URL can select a local exact ISO.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { hostAction } from "./gecko-probe-actions.mjs";

const [base, pointerPath, output, mode] = process.argv.slice(2);
if (!base || !pointerPath || !output) throw Error("Expected BASE POINTER OUTPUT [baseline]");
const out = resolve(output);
mkdirSync(out, { recursive: true });
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
const fixture = readFileSync(new URL("./fixtures/gecko-saves.html", import.meta.url), "utf8");
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "saves"], {
  encoding: "utf8",
});
if (scope.status !== 0) throw Error(scope.stderr);
const session = `${scope.stdout.trim()}-${String(process.pid)}`;
const browserArgs = [process.env.AGENT_BROWSER_ARGS, "--enable-features=CanvasDrawElement"]
  .filter(Boolean)
  .join(",");
/** @type {Record<string,unknown>&{session:string,mode:string,image:z.infer<typeof geckoPointerSchema>["image"],checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],origins?:string[],lastOrigin?:string,driverRestarts?:unknown[],menuGeometry?:unknown[]}} */
const report = { session, mode: mode || "full", image: pointer.image, checks: [], errors: [] };
/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const r = spawnSync(
    cli,
    ["--session", session, "--pin-tab", "--hide-scrollbars", "false", ...args],
    {
      input,
      encoding: "utf8",
      timeout: 180000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, AGENT_BROWSER_ARGS: browserArgs },
    },
  );
  if (r.status !== 0) throw Error(r.stderr || r.stdout || String(r.error));
  return r.stdout.trim();
}
/** @param {string} source @returns {unknown} */
function evaluate(source) {
  const r = z
    .looseObject({
      success: z.boolean(),
      data: z
        .looseObject({
          result: z.unknown().optional(),
          origin: z.string().optional(),
          lifecycle: z
            .looseObject({
              relaunchedBrowser: z.boolean().optional(),
              restartedBackground: z.boolean().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .parse(JSON.parse(command(["--json", "eval", "--stdin"], source)));
  if (!r.success) throw Error(JSON.stringify(r));
  if (!r.data) throw new Error("agent-browser evaluation omitted its data envelope");
  const origin = r.data.origin;
  if (origin && report.lastOrigin !== origin) {
    (report.origins ??= []).push(origin);
    report.lastOrigin = origin;
  }
  if (r.data.lifecycle?.relaunchedBrowser || r.data.lifecycle?.restartedBackground) {
    (report.driverRestarts ??= []).push(r.data.lifecycle);
  }
  return r.data.result;
}
/** @param {string} source */
const guest = (source) =>
  evaluate(
    `geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)}).then(JSON.parse)`,
  );
/** @param {number} ms */
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** @param {()=>unknown} fn @param {number} [timeout] */
async function until(fn, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const value = fn();
    if (value) return value;
    await pause(200);
  }
  throw Error("Timed out waiting for native save state");
}
/** @param {string} name @param {unknown} ok @param {unknown} [detail] */
function check(name, ok, detail) {
  report.checks.push({ name, ok: !!ok, detail });
  if (!ok) throw Error(name);
  console.log(JSON.stringify(report.checks.at(-1)));
}
/** @param {string} selector */
function point(selector) {
  const r = geckoRectSchema.parse(
    guest(`document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect().toJSON()`),
  );
  const h = geckoRectSchema.parse(
    evaluate("geckoProbeEngine.canvas.getBoundingClientRect().toJSON()"),
  );
  return { x: Math.round(h.x + r.x + r.width / 2), y: Math.round(h.y + r.y + r.height / 2) };
}
/** @param {string} selector @param {string} [button] */
function mouse(selector, button = "left") {
  const p = point(selector);
  command(["mouse", "move", String(p.x), String(p.y)]);
  command(["mouse", "down", button]);
  command(["mouse", "up", button]);
}
const snapshot = () => command(["snapshot"]);
/** @param {string} name */
const shot = (name) => {
  // Parent-owned sheets animate into place; capture their settled geometry.
  command(["wait", "400"]);
  return command(["screenshot", join(out, `${name}.png`)]);
};
/** @param {string} name */
const click = (name) =>
  hostAction(command, ["find", "role", "button", "click", "--name", name, "--exact"], report);
// Menu rows appear as StaticText in AX and agent-browser's role/text finders
// cannot locate these open-shadow-root rows. Read their bounds, then send real
// pointer input; do not invoke handlers or bypass hit testing.
/** @param {string} label */
function clickMenu(label) {
  const rect = geckoRectSchema.parse(
    evaluate(
      `(()=>{const menu=document.querySelector('[role="menu"]');const text=[...menu.shadowRoot.querySelectorAll('span')].find(e=>e.textContent===${JSON.stringify(label)});if(!text)throw Error('Missing menu row');return text.parentElement.getBoundingClientRect().toJSON();})()`,
    ),
  );
  report.menuGeometry ??= [];
  report.menuGeometry.push({ label, rect });
  command([
    "mouse",
    "move",
    String(Math.round(rect.x + rect.width / 2)),
    String(Math.round(rect.y + rect.height / 2)),
  ]);
  command(["mouse", "down", "left"]);
  command(["mouse", "up", "left"]);
}
/** @param {string} selector @param {string} label */
async function menuSave(selector, label) {
  report.phase = `${label} ${selector}`;
  mouse(selector, "right");
  await until(() => snapshot().includes(label));
  clickMenu(label);
}
async function chooser() {
  await until(() => snapshot().includes('textbox "File name"'));
}
/** @param {string} name */
async function saveAs(name) {
  report.phase = `save ${name}`;
  await chooser();
  command(["find", "role", "textbox", "fill", name, "--name", "File name", "--exact"]);
  click("Save");
}
/** @param {string} name */
const file = (name) =>
  fileSchema
    .nullable()
    .parse(
      evaluate(
        `(async()=>{const f=await import('/sdk/system/files.ts');const p='/Home/Documents/'+${JSON.stringify(name)};if(!await f.stat(p))return null;const b=await f.readBlob(p);return {bytes:[...new Uint8Array(await b.arrayBuffer())],text:await b.text(),size:b.size};})()`,
      ),
    );
/** @param {string} name */
async function saved(name) {
  return fileSchema.parse(await until(() => file(name), 30000));
}
try {
  report.phase = "open";
  command(["open", `${base}/?user=NativeSave&saver=0&welcome=0&mocknet=1`]);
  command(["set", "viewport", "1280", "900"]);
  await until(
    () =>
      evaluate(
        "!!navigator.serviceWorker.controller && !!document.querySelector('.yore-taskbar,#yore-taskbar')",
      ),
    90000,
  );
  evaluate(
    "localStorage['yore.gecko.saveDebug']='1';localStorage['yore.gecko.chromeDebug']='1';true",
  );
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ pointer, fixture, isoUrl: process.env.GECKO_PROBE_ISO_URL })}))`,
  );
  await until(
    () =>
      evaluate("globalThis.geckoProbeEngine?.canvas.isConnected && !!geckoProbeEngine.cmd") &&
      guest("document.title") === "Gecko native save probe",
    150000,
  );
  evaluate(
    `(async()=>{const f=await import('/sdk/system/files.ts');await f.writeText('/Home/Documents/save-source.txt','Saved text: café 🌊.');await f.writeBlob('/Home/Documents/save-source.bin',new Uint8Array([0,255,128,65,13,10]));return true;})()`,
  );
  report.phase = "save fixture loaded";
  shot("save-fixture");
  if (mode === "baseline") {
    mouse("#page-text", "right");
    await until(() => snapshot().includes("Save Page As"));
    shot("before-save-menu");
    clickMenu("Save Page As…");
    await pause(1000);
    shot("before-save-no-dialog");
    check(
      "shipped save action opens no destination chooser",
      !snapshot().includes('textbox "File name"'),
    );
  } else {
    await menuSave("#text", "Save Link As…");
    await chooser();
    shot("save-dialog-light");
    check("resource filename is suggested", snapshot().includes("save-source.txt"));
    await saveAs("saved-café-波.txt");
    check(
      "text resource saves exact Unicode bytes and filename",
      (await saved("saved-café-波.txt")).text === "Saved text: café 🌊.",
    );

    if (mode !== "resources") {
      mouse("#binary");
      await chooser();
      check("download attribute supplies filename", snapshot().includes("payload.bin"));
      await saveAs("saved-binary.bin");
      check(
        "native binary download preserves bytes",
        JSON.stringify((await saved("saved-binary.bin")).bytes) === "[0,255,128,65,13,10]",
      );
      mouse("#empty");
      await saveAs("saved-empty.bin");
      check("zero-byte download is retained", (await saved("saved-empty.bin")).size === 0);

      mouse("#large");
      await saveAs("saved-large.bin");
      await until(
        () =>
          evaluate(
            "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Documents/saved-large.bin')).then(Boolean)",
          ),
        60000,
      );
      const digest = z.looseObject({ size: z.number(), hash: z.string() }).parse(
        evaluate(`(async()=>{
        const f=await import('/sdk/system/files.ts');
        const b=await f.readBlob('/Home/Documents/saved-large.bin');
        const hash=await crypto.subtle.digest('SHA-256',await b.arrayBuffer());
        return {size:b.size,hash:[...new Uint8Array(hash)].map(n=>n.toString(16).padStart(2,'0')).join('')};
      })()`),
      );
      const expectedHash = createHash("sha256")
        .update(Uint8Array.from({ length: 8 * 1024 * 1024 }, (_, i) => i % 256))
        .digest("hex");
      check(
        "large binary download retains every chunk",
        digest.size === 8 * 1024 * 1024 && digest.hash === expectedHash,
        digest,
      );

      mouse("#attachment");
      await saveAs("saved-attachment.bin");
      check(
        "ordinary binary response uses native download handling",
        JSON.stringify((await saved("saved-attachment.bin")).bytes) === "[0,255,128,65,13,10]",
      );
    }

    await menuSave("#image", "Save Image As…");
    await saveAs("saved-image.svg");
    check(
      "image save retains SVG bytes",
      (await saved("saved-image.svg")).text.includes('fill="#336699"'),
    );
    await menuSave("#page-text", "Save Page As…");
    await chooser();
    check("page format is explicit", command(["snapshot"]).includes("HTML only"));
    await saveAs("saved-page.html");
    const page = await saved("saved-page.html");
    check("page save serializes the current document", page.text.includes("Saved page: café 🌊."));
    check(
      "page links become absolute",
      /href="http[^"]+save-source.txt"/.test(page.text),
      page.text.slice(0, 1200),
    );

    await menuSave("#text", "Save Link As…");
    await chooser();
    click("Cancel");
    await until(() => !snapshot().includes('textbox "File name"'));
    check("cancel releases host destination", evaluate("geckoProbeEngine.saves.size") === 0);

    evaluate(
      `import('/sdk/system/files.ts').then(f=>f.writeText('/Home/Documents/saved-text.txt','keep me'))`,
    );
    await menuSave("#text", "Save Link As…");
    await saveAs("saved-text.txt");
    await until(() => snapshot().includes('button "Replace"'));
    shot("overwrite-confirmation");
    click("Cancel");
    await until(() => evaluate("geckoProbeEngine.saves.size") === 0);
    check("declining overwrite retains the original", file("saved-text.txt")?.text === "keep me");
    await menuSave("#text", "Save Link As…");
    await saveAs("saved-text.txt");
    await until(() => snapshot().includes('button "Replace"'));
    click("Replace");
    await until(() => file("saved-text.txt")?.text === "Saved text: café 🌊.");
    check("confirmed overwrite replaces the content", true);

    // The installed engine disc is an actual read-only VFS mount. Choose it
    // through the shared picker to exercise the real failed-write path.
    await menuSave("#text", "Save Link As…");
    await chooser();
    click("Type a path");
    command([
      "find",
      "role",
      "textbox",
      "fill",
      "/Discs/Gecko Engine",
      "--name",
      "Path",
      "--exact",
    ]);
    command(["press", "Enter"]);
    await until(() => !snapshot().includes('textbox "Path"'));
    await saveAs("cannot-write.txt");
    await until(() => /[Rr]ead.only|EROFS/.test(snapshot()));
    shot("save-readonly-error");
    check("a real read-only destination reports failure", /[Rr]ead.only|EROFS/.test(snapshot()));
    click("OK");
    await until(() => evaluate("geckoProbeEngine.saves.size") === 0);
    check(
      "failed write leaves no destination file",
      evaluate(
        "import('/sdk/system/files.ts').then(f=>f.stat('/Discs/Gecko Engine/cannot-write.txt')).then(e=>!e)",
      ),
    );

    evaluate("import('/sdk/system/files.ts').then(f=>f.mkdir('/Home/Documents/save-folder'));true");
    await until(() =>
      evaluate(
        "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Documents/save-folder')).then(Boolean)",
      ),
    );
    await menuSave("#text", "Save Link As…");
    await saveAs("save-folder");
    await until(() => snapshot().includes("A folder already uses that name"));
    shot("save-folder-error");
    click("OK");
    await until(() => evaluate("geckoProbeEngine.saves.size") === 0);
    check(
      "saving over a folder is rejected without changing it",
      evaluate(
        "import('/sdk/system/files.ts').then(f=>f.stat('/Home/Documents/save-folder')).then(e=>e.type==='folder')",
      ),
    );

    command(["set", "media", "dark"]);
    evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('purple'), true))");
    await menuSave("#text", "Save Link As…");
    await chooser();
    shot("save-dialog-dark-purple");
    evaluate("import('/sdk/system/appearance.ts').then((m) => (m.setAccent('green'), true))");
    shot("save-dialog-dark-green");
    click("Cancel");
    await until(() => evaluate("geckoProbeEngine.saves.size") === 0);

    guest("(()=>{setTimeout(()=>location.href='about:blank',6000);return true})()");
    await menuSave("#text", "Save Link As…");
    await chooser();
    await until(() => !snapshot().includes('textbox "File name"'), 15000);
    check(
      "content navigation withdraws its native save request",
      evaluate("geckoProbeEngine.saves.size") === 0 && guest("location.href") === "about:blank",
    );
    evaluate(
      "geckoProbeEngine.load('http://local.buzz.internal/Home/Documents/gecko-probe.html');true",
    );
    await until(() => guest("document.title") === "Gecko native save probe", 60000);

    await menuSave("#text", "Save Link As…");
    await chooser();
    evaluate("geckoProbeEngine.load('about:blank');true");
    await until(() => !snapshot().includes('textbox "File name"'));
    check("navigation aborts the save chooser", evaluate("geckoProbeEngine.saves.size") === 0);
    shot("after-navigation");

    evaluate(`(async()=>{
      globalThis.firstSaveEngine=geckoProbeEngine;
      const apps=await import('/sdk/system/apps.ts');
      await apps.openApp('surf',{url:'file:///Home/Documents/saved-page.html'});
      const end=Date.now()+60000;
      while(Date.now()<end){
        if(geckoProbeEngine!==firstSaveEngine && geckoProbeEngine.cmd) return true;
        await new Promise(r=>setTimeout(r,100));
      }
      throw Error('Second Surf engine did not start');
    })()`);
    await until(() => guest("document.title") === "Gecko native save probe", 60000);
    check(
      "saved HTML reopens in a second Surf window",
      guest("document.querySelector('#page-text').textContent") ===
        "Saved page: café 🌊. Resources retain absolute links.",
    );
    await menuSave("#text", "Save Link As…");
    await chooser();
    check(
      "two windows keep separate save requests",
      evaluate("firstSaveEngine.saves.size===0 && geckoProbeEngine.saves.size===1"),
    );
    shot("save-second-window");
    evaluate(`(async()=>{
      const apps=await import('/sdk/system/apps.ts');
      const windows=await import('/sdk/system/windows.ts');
      return windows.closeWindow(apps.appWindows('surf').at(-1));
    })()`);
    await until(
      () =>
        evaluate("geckoProbeEngine.destroyed && geckoProbeEngine.saves.size===0") &&
        !snapshot().includes('textbox "File name"'),
    );
    check("closing the owner withdraws its save chooser", true);
    check(
      "closing a saving window leaves its sibling usable",
      evaluate("firstSaveEngine.evalChrome('document.title')") === "",
    );
    shot("after-owner-close");
  }
} catch (error) {
  report.errors.push(String(error));
  try {
    shot("failure");
    writeFileSync(join(out, "snapshot.txt"), snapshot());
    writeFileSync(
      join(out, "failure-state.json"),
      JSON.stringify(
        evaluate(
          "({url:location.href,queue:globalThis.geckoProbeEngine?.queue?.length,saves:[...(globalThis.geckoProbeEngine?.saves||[])].map(([id,s])=>({id,chunks:s.chunks.length,target:s.target?.name,aborted:s.controller.signal.aborted,finishing:s.finishing,error:s.error}))})",
        ),
        null,
        2,
      ),
    );
  } catch {}
} finally {
  try {
    writeFileSync(join(out, "console.txt"), command(["console"]));
  } catch {}
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
  if (!process.env.GECKO_PROBE_KEEP_OPEN)
    try {
      command(["close"]);
    } catch {}
}
console.log(JSON.stringify({ checks: report.checks.length, errors: report.errors, session }));
if (report.errors.length) process.exitCode = 1;
