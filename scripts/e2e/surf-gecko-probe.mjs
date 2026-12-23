#!/usr/bin/env node
import { z } from "zod";
import { unwrapAgentBrowserResponse } from "./lib/agent-browser-response.ts";
import {
  geckoPointerSchema,
  geckoPointSchema,
  geckoSizeSchema,
  geckoRectSchema,
  geckoDiscSchema,
  geckoGuestSchema,
  geckoEnvironmentSchema,
} from "./lib/gecko-report-schemas.mjs";
// Exact-disc verification inside Surf, driven only through agent-browser.
// Usage: node scripts/e2e/surf-gecko-probe.mjs BASE POINTER_JSON OUT_DIR [CASE]
// CASE: webgl-first, webgl2-first, webgl-first-nojit, webgl2-first-nojit
// GECKO_PROBE_ISO_URL optionally serves the exact disc from a local URL.
// GECKO_PROBE_UPGRADE_FROM and GECKO_PROBE_UPGRADE_ISO_URL first boot an older disc.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { PNG } from "pngjs";
import { inspectPopupTheme, probeTheme } from "./gecko-theme-probe.mjs";
import { hostAction } from "./gecko-probe-actions.mjs";

const [base, pointerPath, outputPath, scenario = "webgl-first"] = process.argv.slice(2);
if (!base || !pointerPath || !outputPath || !/^(webgl|webgl2)-first(-nojit)?$/.test(scenario)) {
  throw new Error("Usage: surf-gecko-probe.mjs BASE POINTER_JSON OUT_DIR [CASE]");
}
const out = resolve(outputPath);
mkdirSync(out, { recursive: true });
const pointer = geckoPointerSchema.parse(JSON.parse(readFileSync(pointerPath, "utf8")));
const fixture = readFileSync(new URL("./fixtures/gecko-probe.html", import.meta.url), "utf8");
const cli = resolve("node_modules/.bin/agent-browser");
const scope = spawnSync(cli, ["session", "id", "--scope", "worktree", "--prefix", "gecko-probe"], {
  encoding: "utf8",
  timeout: 10000,
});
if (scope.status !== 0)
  throw new Error(scope.stderr || "Could not determine browser session scope");
const session = `${scope.stdout.trim()}-${scenario}-${String(process.pid)}`;
/** @type {Record<string,unknown>&{session:string,scenario:string,image:z.infer<typeof geckoPointerSchema>["image"],version:string|number,checks:{name:string,ok:boolean,detail?:unknown}[],errors:string[],upgradeFrom?:z.infer<typeof geckoDiscSchema>,environment?:z.infer<typeof geckoEnvironmentSchema>,guest?:z.infer<typeof geckoGuestSchema>}} */
const report = {
  session,
  scenario,
  image: pointer.image,
  version: pointer.version,
  checks: [],
  errors: [],
};
/** @param {string[]} args @param {string} [input] */
function command(args, input) {
  const result = spawnSync(cli, ["--session", session, ...args], {
    input,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(
      `${String(args[0])}: ${String(result.stderr || result.stdout || result.error)}`,
    );
  return result.stdout.trim();
}
/** @param {string} source @returns {unknown} */
function evaluate(source) {
  return unwrapAgentBrowserResponse(command(["--json", "eval", "--stdin"], source));
}
/** @param {string} source @param {number} [timeout] */
async function until(source, timeout = 60_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = evaluate(source);
    if (result) return result;
    await new Promise((done) => setTimeout(done, 500));
  }
  throw new Error(`Timed out waiting for ${source}`);
}
/** @param {string} text @param {number} [timeout] */
async function hostSnapshotContaining(text, timeout = 8000) {
  const end = Date.now() + timeout;
  do {
    const snapshot = command(["snapshot"]);
    if (snapshot.includes(text)) return snapshot;
    await new Promise((done) => setTimeout(done, 250));
  } while (Date.now() < end);
  return "";
}
/** @param {string} source */
function guest(source) {
  return evaluate(
    `(async()=>JSON.parse(await geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)})))()`,
  );
}
/** @param {string} source */
function guestPredicate(source) {
  return `(async()=>JSON.parse(await geckoProbeEngine.evalChrome(${JSON.stringify(`JSON.stringify(${source})`)})))()`;
}
/** @param {string} name @param {unknown} condition @param {unknown} [detail] */
function check(name, condition, detail) {
  report.checks.push({ name, ok: !!condition, detail });
  if (!condition) report.errors.push(name);
}
async function waitForSurface() {
  await until(
    `(() => {
    const c = geckoProbeEngine.canvas;
    const r = c.getBoundingClientRect();
    return c.getRootNode().elementFromPoint(r.x+20,r.y+20) === c;
  })()`,
    45000,
  );
}
/** @param {{x:number,y:number}} point @param {number} deltaY */
async function wheelAt(point, deltaY) {
  // agent-browser 0.36's CLI wheel command dispatches at (0,0), even after
  // mouse move. Its documented stream input accepts explicit coordinates.
  // Keep agent-browser as the sole driver and verify actual event delivery.
  const stream = z
    .looseObject({
      data: z.looseObject({ enabled: z.boolean(), port: z.number().nullable().optional() }),
    })
    .parse(JSON.parse(command(["--json", "stream", "status"]))).data;
  if (!stream.enabled) throw new Error("agent-browser input stream is not enabled");
  const count = z.number().parse(evaluate("geckoProbeWheels.length"));
  const socket = new WebSocket(`ws://127.0.0.1:${String(stream.port)}/?pacing=ack&maxFps=1`);
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Browser stream timeout"));
      }, 5000);
      socket.onopen = () => {
        clearTimeout(timeout);
        resolve();
      };
      socket.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("Browser stream failed"));
      };
    });
    socket.send(
      JSON.stringify({
        type: "input_mouse",
        eventType: "mouseWheel",
        ...point,
        deltaX: 0,
        deltaY,
      }),
    );
    await until(`geckoProbeWheels.length > ${String(count)}`, 5000);
  } finally {
    socket.close();
  }
}
/** @param {string} value @param {string} [name] */
function fillHostTextbox(value, name) {
  const args = ["find", "role", "textbox", "click"];
  if (name !== undefined) args.push("--name", name, "--exact");
  hostAction(command, args, report);
  command(["press", "Home"]);
  command(["press", "Shift+End"]);
  command(["press", "Backspace"]);
  for (const key of value) command(["press", key === " " ? "Space" : key]);
}
/** @param {string} selector @param {string} [button] */
function clickGuest(selector, button = "left") {
  // An inline link can wrap across two lines. Its bounding-box center can land
  // in empty space, so click the first visible fragment instead.
  const rectScript = `JSON.stringify(Array.from(document.querySelector(${JSON.stringify(selector)}).getClientRects()).find(r=>r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight)?.toJSON())`;
  const point = geckoPointSchema.parse(
    evaluate(`(async()=>{
    const engine = geckoProbeEngine;
    const rect = JSON.parse(await engine.evalChrome(${JSON.stringify(rectScript)}));
    const host = engine.canvas.getBoundingClientRect();
    return { x: host.x + rect.x + rect.width/2, y: host.y + rect.y + rect.height/2 };
  })()`),
  );
  command(["mouse", "move", String(Math.round(point.x)), String(Math.round(point.y))]);
  command(["mouse", "down", button]);
  command(["mouse", "up", button]);
}
try {
  const launch =
    process.platform === "linux"
      ? ["--args", "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader"]
      : [];
  command([...launch, "open", `${base}/?user=GeckoProbe&saver=0&welcome=0&mocknet=1`]);
  command(["set", "viewport", "1280", "900"]);
  await until(
    "!!navigator.serviceWorker.controller && !!document.querySelector('#yore-taskbar, .yore-taskbar')",
  );
  const config = {
    pointer,
    fixture,
    isoUrl: process.env.GECKO_PROBE_ISO_URL,
    reverse: scenario.startsWith("webgl2"),
    nojit: scenario.endsWith("-nojit"),
    glTrace: process.env.GECKO_PROBE_GL_TRACE === "1",
    chromeTrace: process.env.GECKO_PROBE_CHROME_TRACE === "1",
  };
  if (process.env.GECKO_PROBE_UPGRADE_FROM) {
    const previous = geckoPointerSchema.parse(
      JSON.parse(readFileSync(process.env.GECKO_PROBE_UPGRADE_FROM, "utf8")),
    );
    evaluate(
      `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify({ ...config, pointer: previous, isoUrl: process.env.GECKO_PROBE_UPGRADE_ISO_URL })}))`,
    );
    await until(
      `(async()=>{
        const e=globalThis.geckoProbeEngine;
        return e?.canvas.isConnected && !!e.cmd &&
          /Gecko probe (PASS|FAIL)/.test(await e.evalChrome('document.title'));
      })()`,
      120_000,
    );
    await waitForSurface();
    report.upgradeFrom = geckoDiscSchema.parse(
      evaluate(`(async()=>{
      globalThis.geckoProbePreviousEngine = geckoProbeEngine;
      const files = await import('/sdk/system/files.ts');
      const record = await files.stat('/Home/Library/packages/Discs/gecko.iso');
      await (await import('/sdk/system/apps.ts')).killApp('surf');
      return {version:record.pkgVersion,size:record.size};
    })()`),
    );
    await until("!geckoProbePreviousEngine.canvas.isConnected");
    check(
      "previous disc booted before update",
      report.upgradeFrom.version === previous.version,
      report.upgradeFrom,
    );
  }
  evaluate(
    `import('/scripts/e2e/gecko-probe-setup.mjs').then(m=>m.setup(${JSON.stringify(config)}))`,
  );
  await until(
    `(async()=>{
    const e=globalThis.geckoProbeEngine;
    if (!e?.canvas.isConnected || !e.cmd) return false;
    const title = await e.evalChrome('document.title');
    return title === 'Gecko probe PASS' || title === 'Gecko probe FAIL';
  })()`,
    120_000,
  );
  await waitForSurface();
  if (report.upgradeFrom) {
    const installed = geckoDiscSchema.extend({ freshEngine: z.boolean() }).parse(
      evaluate(`(async()=>{
      const files = await import('/sdk/system/files.ts');
      const record = await files.stat('/Home/Library/packages/Discs/gecko.iso');
      return {version:record.pkgVersion,size:record.size,freshEngine:geckoProbeEngine !== geckoProbePreviousEngine};
    })()`),
    );
    check(
      "installed disc replaced and new engine booted",
      installed.version === pointer.version &&
        installed.size === pointer.image.bytes &&
        installed.freshEngine,
      installed,
    );
  }
  await until(guestPredicate("probe.network && !probe.network.pending"), 15000);
  const network = z
    .looseObject({ ok: z.boolean(), reads: z.boolean().optional() })
    .parse(guest("probe.network"));
  check("HTTP script through Surf TCP transport", network.ok, network);
  check("a local page's script reads no file", network.reads === false, network);
  report.environment = geckoEnvironmentSchema.parse(
    evaluate(
      `({userAgent:navigator.userAgent,jitDisabled:!!geckoProbeEngine.opts.env.GECKO_NOWASMJIT,gpu:!!geckoProbeEngine.opts.env.GECKO_GPU})`,
    ),
  );
  check(
    "requested JIT mode applied",
    report.environment.jitDisabled === scenario.endsWith("-nojit"),
    report.environment,
  );
  report.initMs = evaluate("globalThis.geckoProbeInitMs");
  report.firstSurfaceMs = evaluate("performance.now() - geckoProbeStart");
  report.guest = geckoGuestSchema.parse(guest("probe"));
  for (const item of report.guest.checks) check(item.name, item.ok, item.detail || item.error);
  const locations = z.array(geckoPointSchema.extend({ id: z.string() })).parse(
    evaluate(`(async()=>{
    const e=geckoProbeEngine; const host=e.canvas.getBoundingClientRect();
    const boxes=JSON.parse(await e.evalChrome('JSON.stringify(["webgl","webgl2"].map(id=>({id,box:document.getElementById(id).getBoundingClientRect().toJSON()})))'));
    return boxes.map(({id,box})=>({id,x:host.x+box.x+box.width/2,y:host.y+box.y+box.height/2}));
  })()`),
  );
  const screenshot = join(out, `${scenario}.png`);
  command(["screenshot", screenshot]);
  const png = PNG.sync.read(readFileSync(screenshot));
  for (const point of locations) {
    const i = (Math.round(point.y) * png.width + Math.round(point.x)) * 4;
    const pixel = Array.from(png.data.subarray(i, i + 4));
    check(
      `${point.id} displayed color`,
      pixel[0] >= 250 && Math.abs(pixel[1] - 64) <= 4 && pixel[2] <= 4,
      pixel,
    );
  }
  const sizeBefore = geckoSizeSchema.parse(guest("({width:innerWidth,height:innerHeight})"));
  const resizePoint = geckoPointSchema.parse(
    evaluate(`(() => {
    let node=geckoProbeEngine.canvas;
    while(node) {
      const window=node.closest?.('.yore-window[app="surf"]');
      if(window) { const r=window.getBoundingClientRect(); return {x:r.right-3,y:r.bottom-3}; }
      node=node.getRootNode().host;
    }
    throw new Error('Surf window not found');
  })()`),
  );
  command(["mouse", "move", String(resizePoint.x), String(resizePoint.y)]);
  command(["mouse", "down"]);
  command(["mouse", "move", String(resizePoint.x + 120), String(resizePoint.y + 90)]);
  command(["mouse", "up"]);
  const resized = await until(
    guestPredicate(
      `innerWidth > ${String(sizeBefore.width)} && innerHeight > ${String(sizeBefore.height)}`,
    ),
    8000,
  ).catch(() => false);
  check("window resize reaches Gecko", resized, {
    before: sizeBefore,
    after: guest("({width:innerWidth,height:innerHeight})"),
  });
  command(["screenshot", join(out, `${scenario}-resize.png`)]);
  clickGuest("#text");
  command(["press", "Control+a"]);
  for (const key of ["S", "u", "r", "f", "4", "2"]) command(["press", key]);
  clickGuest("form button");
  const interactions = z
    .array(z.looseObject({ name: z.string(), value: z.unknown().optional() }))
    .parse(guest("probe.interactions"));
  check(
    "keyboard and form submission",
    interactions.some((i) => i.name === "submit" && i.value === "Surf42"),
    interactions,
  );
  report.finalTitle = guest("document.title");
  command(["screenshot", join(out, `${scenario}-input.png`)]);
  clickGuest("#choice");
  const popupState = `(() => {
    // Native popup canvases have no semantic DOM contents. Inspect the pixels
    // actually painted by the platform popup host and return their visible bounds.
    for(const canvas of document.querySelectorAll('body > div > canvas[tabindex="-1"]')) {
      const rect=canvas.getBoundingClientRect();
      if(rect.width <= 0 || rect.height <= 0) continue;
      const pixels=canvas.getContext('2d')?.getImageData(0,0,canvas.width,canvas.height).data;
      if(pixels?.some((value,i)=>i%4 === 3 && value > 0)) return rect.toJSON();
    }
    return false;
  })()`;
  const waitPopup = async () => geckoRectSchema.parse(await until(popupState, 8000));
  const waitPopupClosed = () => until(`!(${popupState})`, 8000);
  const popup = await waitPopup().catch(/** @returns {false} */ () => false);
  check("select popup pixels reach the host", !!popup, popup);
  command(["screenshot", join(out, `${scenario}-select-popup.png`)]);
  if (popup) {
    // The simple fixture has three equal-height rows; the popup's center is
    // the middle option, including its symmetric native border/padding.
    command([
      "mouse",
      "move",
      String(Math.round(popup.x + popup.width / 2)),
      String(Math.round(popup.y + popup.height / 2)),
    ]);
    command(["mouse", "down", "left"]);
    command(["mouse", "up", "left"]);
    await waitPopupClosed();
    await until(guestPredicate(`document.querySelector('#choice').value === 'Second'`), 8000);
    const events = guest("probe.selectEvents");
    check(
      "pointer selection fires one input then change",
      JSON.stringify(events) ===
        JSON.stringify([
          { id: "choice", type: "input", value: "Second" },
          { id: "choice", type: "change", value: "Second" },
        ]),
      events,
    );
    clickGuest("#choice");
    await waitPopup();
    command(["press", "ArrowDown"]);
    command(["press", "Enter"]);
    await waitPopupClosed();
    const keyboardSelection = guest("document.querySelector('#choice').value");
    check("open popup keyboard selection", keyboardSelection === "Third", keyboardSelection);

    const beforeCancel = z.number().parse(guest("probe.selectEvents.length"));
    clickGuest("#choice");
    await waitPopup();
    command(["press", "ArrowUp"]);
    command(["press", "Escape"]);
    await waitPopupClosed();
    const escaped = z
      .looseObject({ value: z.string(), events: z.number() })
      .parse(
        guest("({value:document.querySelector('#choice').value,events:probe.selectEvents.length})"),
      );
    check(
      "Escape cancels popup without change events",
      escaped.value === "Third" && escaped.events === beforeCancel,
      escaped,
    );
    clickGuest("#choice");
    await waitPopup();
    clickGuest("#text");
    await waitPopupClosed();
    const outside = z
      .looseObject({ value: z.string(), events: z.number() })
      .parse(
        guest("({value:document.querySelector('#choice').value,events:probe.selectEvents.length})"),
      );
    check(
      "outside click dismisses popup without changing selection",
      outside.value === "Third" && outside.events === beforeCancel,
      outside,
    );

    clickGuest("#grouped");
    await waitPopup();
    command(["screenshot", join(out, `${scenario}-select-grouped.png`)]);
    command(["press", "ArrowDown"]);
    command(["press", "Enter"]);
    await waitPopupClosed();
    const grouped = z
      .looseObject({ value: z.string() })
      .parse(
        guest(
          "({value:document.querySelector('#grouped').value,events:probe.selectEvents.filter(e=>e.id==='grouped')})",
        ),
      );
    check(
      "popup skips disabled options and disabled optgroups",
      grouped.value === "unicode",
      grouped,
    );

    clickGuest("#choice");
    await waitPopup();
    guest(
      `(()=>{const o=document.createElement('option');o.text='Fourth';document.querySelector('#choice').append(o);return true;})()`,
    );
    await until(
      `(()=>{const p=${popupState};return p && p.height > ${String(popup.height)};})()`,
      8000,
    );
    command(["press", "End"]);
    command(["press", "Enter"]);
    await waitPopupClosed();
    const mutated = guest("document.querySelector('#choice').value");
    check("open popup tracks option mutations", mutated === "Fourth", mutated);
    command(["screenshot", join(out, `${scenario}-select-chosen.png`)]);

    guest(`(()=>{
      const select=document.querySelector('#choice');
      select.replaceChildren(...Array.from({length:60},(_,i)=>new Option('Option '+i,String(i))));
      return true;
    })()`);
    clickGuest("#choice");
    const longPopup = await waitPopup();
    const viewport = geckoSizeSchema.parse(evaluate("({width:innerWidth,height:innerHeight})"));
    check(
      "long popup stays inside the host viewport",
      longPopup.left >= 0 &&
        longPopup.top >= 0 &&
        longPopup.right <= viewport.width &&
        longPopup.bottom <= viewport.height,
      longPopup,
    );
    evaluate(`(()=>{
      for(const canvas of document.querySelectorAll('body > div > canvas[tabindex="-1"]'))
        canvas.addEventListener('wheel',e=>geckoProbeWheels.push({x:e.deltaX,y:e.deltaY,mode:e.deltaMode,popup:true}),{passive:true});
      return true;
    })()`);
    const popupPixels = `(()=>{
      const canvas=[...document.querySelectorAll('body > div > canvas[tabindex="-1"]')].find(c=>c.getBoundingClientRect().width>0);
      return canvas?.toDataURL();
    })()`;
    const beforePixels = evaluate(popupPixels);
    const pageScroll = z.number().parse(guest("scrollY"));
    const longPoint = {
      x: Math.round(longPopup.x + longPopup.width / 2),
      y: Math.round(longPopup.y + 80),
    };
    await wheelAt(longPoint, 500);
    await until(`(${popupPixels}) !== ${JSON.stringify(beforePixels)}`, 8000);
    command(["screenshot", join(out, `${scenario}-select-scrolled.png`)]);
    command(["mouse", "move", String(longPoint.x), String(longPoint.y)]);
    command(["mouse", "down", "left"]);
    command(["mouse", "up", "left"]);
    await waitPopupClosed();
    const scrolledSelect = z
      .looseObject({ index: z.number(), scroll: z.number() })
      .parse(guest("({index:document.querySelector('#choice').selectedIndex,scroll:scrollY})"));
    check(
      "popup wheel scrolls options without scrolling the page",
      scrolledSelect.index > 4 && scrolledSelect.scroll === pageScroll,
      scrolledSelect,
    );
    clickGuest("#choice");
    await waitPopup();
    command(["press", "End"]);
    command(["press", "Enter"]);
    await waitPopupClosed();
    check(
      "long popup keyboard reaches the last option",
      guest("document.querySelector('#choice').value") === "59",
    );
    clickGuest("#choice");
    await waitPopup();
    guest("(()=>{document.querySelector('#choice').remove();return true;})()");
    check("removing the select closes its popup", await waitPopupClosed());
  } else {
    check("pointer selection fires one input then change", false, "No visible native popup");
    // Preserve baseline keyboard coverage when comparing a disc without a popup.
    command(["press", "ArrowDown"]);
    command(["press", "Enter"]);
    const selection = guest("document.querySelector('#choice').value");
    check("select control", selection === "Second", selection);
  }
  // Focusing the select may scroll the guest by itself, moving its heading
  // above the viewport. Place the pointer inside a visible body area instead.
  const wheelPoint = geckoPointSchema.parse(
    evaluate(`(() => {
    const r = geckoProbeEngine.canvas.getBoundingClientRect();
    return {x:r.right-30,y:r.bottom-30};
  })()`),
  );
  command(["mouse", "move", String(wheelPoint.x), String(wheelPoint.y)]);
  const scrollBefore = z.number().parse(guest("scrollY"));
  await wheelAt(wheelPoint, 400);
  const scrollPosition = z
    .number()
    .parse(await until(guestPredicate(`scrollY > ${String(scrollBefore)} && scrollY`), 8000));
  check("wheel scrolling", scrollPosition > scrollBefore, {
    before: scrollBefore,
    after: scrollPosition,
  });
  command(["screenshot", join(out, `${scenario}-scroll.png`)]);
  try {
    // Gecko caps a single wheel step to the viewport. Send repeated real input
    // until the root reaches the top; don't assume one large delta bypasses it.
    for (let i = 0; i < 5 && z.number().parse(guest("scrollY")) > 0; i++) {
      const before = z.number().parse(guest("scrollY"));
      await wheelAt(wheelPoint, -400);
      await until(guestPredicate(`scrollY < ${String(before)}`), 8000);
    }
    await until(guestPredicate("scrollY === 0"), 8000);
    check("wheel scroll back to top", true);
  } catch {
    check("wheel scroll back to top", false, guest("scrollY"));
    // Reset the fixture after recording the failure so it does not prevent
    // independent navigation/dialog checks from running.
    evaluate("geckoProbeEngine.evalChrome('scrollTo(0,0); \"\"')");
    await until(guestPredicate("scrollY === 0"), 8000);
  }
  report.wheels = evaluate("globalThis.geckoProbeWheels");
  fillHostTextbox("file:///Home/Documents/gecko-next.html");
  command(["find", "role", "button", "click", "--name", "Go", "--exact"]);
  await until(guestPredicate("document.title === 'Gecko next page'"), 15000);
  check("Go submits the edited address", true, guest("location.href"));
  await waitForSurface();
  command(["screenshot", join(out, `${scenario}-go.png`)]);
  fillHostTextbox("file:///Home/Documents/gecko-probe.html");
  command(["find", "role", "button", "click", "--name", "Go", "--exact"]);
  await until(guestPredicate("document.title.startsWith('Gecko probe ')"), 15000);
  await waitForSurface();
  clickGuest("#next");
  await until(guestPredicate("document.title === 'Gecko next page'"), 15000);
  check("link navigation", true, guest("location.href"));
  report.historyBeforeBack = guest("({length:history.length,href:location.href})");
  command(["screenshot", join(out, `${scenario}-next.png`)]);
  try {
    command(["find", "role", "button", "click", "--name", "Back", "--exact"]);
    await until(guestPredicate("document.title.startsWith('Gecko probe ')"), 15000);
    check("history back", true, guest("location.href"));
    for (let cycle = 0; cycle < 3; cycle++) {
      command(["find", "role", "button", "click", "--name", "Forward", "--exact"]);
      await until(guestPredicate("document.title === 'Gecko next page'"), 15000);
      if (cycle === 0) check("history forward", true, guest("location.href"));
      command(["find", "role", "button", "click", "--name", "Back", "--exact"]);
      await until(guestPredicate("document.title.startsWith('Gecko probe ')"), 15000);
    }
    check("repeated history traversal preserves forward entries", true, {
      cycles: 3,
    });
    command(["screenshot", join(out, `${scenario}-history-back.png`)]);
  } catch (error) {
    check("history navigation", false, String(error));
    // Recover through Surf's address form after recording a failed history
    // check, so a baseline failure doesn't hide independent dialog results.
    fillHostTextbox("file:///Home/Documents/gecko-probe.html");
    command(["find", "role", "button", "click", "--name", "Go", "--exact"]);
    await until(guestPredicate("document.title.startsWith('Gecko probe ')"), 15000);
  }
  await waitForSurface();
  clickGuest("#alert");
  const alertSnapshot = await hostSnapshotContaining("Gecko alert probe");
  check("host alert dialog", alertSnapshot.includes("Gecko alert probe"), alertSnapshot);
  if (alertSnapshot.includes("Gecko alert probe")) {
    command(["screenshot", join(out, `${scenario}-alert.png`)]);
    // Let the guest become idle: closing the host dialog must wake Gecko's
    // nested event loop without relying on unrelated page activity.
    await new Promise((done) => setTimeout(done, 2000));
    command(["find", "role", "button", "click", "--name", "OK", "--exact"]);
    await until(
      guestPredicate("probe.interactions.some(i=>i.name==='alert' && i.value==='closed')"),
      8000,
    );
  }
  clickGuest("#prompt");
  const promptSnapshot = await hostSnapshotContaining("Gecko prompt probe");
  check("host prompt dialog", !!promptSnapshot, promptSnapshot);
  if (promptSnapshot) {
    const answer = "  Surf prompt answer  ";
    fillHostTextbox(answer, "");
    command(["find", "role", "button", "click", "--name", "OK", "--exact"]);
    const returned = await until(
      guestPredicate(
        `probe.interactions.some(i=>i.name==='prompt' && i.value===${JSON.stringify(answer)})`,
      ),
      8000,
    ).catch(() => false);
    check("prompt result preserves whitespace", returned, guest("probe.interactions"));
  }
  clickGuest("#next", "right");
  const menu = await until("globalThis.geckoProbeCallbacks.some(c=>c.name==='onContextMenu')", 8000)
    .then(() => command(["snapshot"]))
    .catch(() => "");
  check("host context menu", /Open Link/i.test(menu), menu);
  if (menu) command(["press", "Escape"]);
  if (process.env.GECKO_PROBE_THEME) {
    await probeTheme({
      evaluate,
      guest,
      guestPredicate,
      until,
      command,
      check,
      clickGuest,
      fillHostTextbox,
      waitForSurface,
      out,
      scenario,
      baseline: process.env.GECKO_PROBE_THEME === "baseline",
    });
    fillHostTextbox("file:///Home/Documents/gecko-probe.html");
    command(["find", "role", "button", "click", "--name", "Go", "--exact"]);
    await until(guestPredicate("document.title.startsWith('Gecko probe ')"), 15000);
    await waitForSurface();
  }
  const windowsBefore = evaluate("document.querySelectorAll('.yore-window[app=surf]').length");
  evaluate("globalThis.geckoProbeParentEngine = geckoProbeEngine; true");
  clickGuest("#new");
  const opened = await until(
    `document.querySelectorAll('.yore-window[app=surf]').length > ${String(windowsBefore)}`,
    15000,
  ).catch(() => false);
  check("target blank opens a Surf window", opened);
  if (opened) {
    await until(
      `(async () => {
      const engine=globalThis.geckoProbeEngine;
      if(engine === geckoProbeParentEngine || !engine?.cmd || !engine.canvas.isConnected) return false;
      return await engine.evalChrome('document.title') === 'Gecko next page';
    })()`,
      30000,
    );
    check("new Surf window loads its target", true);
    const parentTitle = evaluate("geckoProbeParentEngine.evalChrome('document.title')");
    check(
      "target blank preserves the original page",
      String(parentTitle).startsWith("Gecko probe "),
      parentTitle,
    );
    await waitForSurface();
    command(["screenshot", join(out, `${scenario}-new-window.png`)]);
  }
  if (process.env.GECKO_PROBE_THEME === "1") await inspectPopupTheme({ evaluate, check });
  report.callbacks = evaluate("geckoProbeCallbacks");
} catch (error) {
  report.errors.push(String(error));
} finally {
  try {
    writeFileSync(join(out, `${scenario}-console.txt`), command(["console"]));
  } catch (error) {
    report.errors.push(`Console capture failed: ${String(error)}`);
  }
  if (process.env.GECKO_PROBE_KEEP_OPEN !== "1") {
    try {
      command(["close"]);
    } catch (error) {
      report.errors.push(`Browser cleanup failed: ${String(error)}`);
    }
  }
  writeFileSync(join(out, `${scenario}.json`), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify(report, null, 2));
}
if (report.errors.length) process.exitCode = 1;
