#!/usr/bin/env node

// Agent-browser-only shell visual capture. This intentionally lives beside the
// old Playwright gallery while that gallery is being retired. All browser
// operations go through the CLI; page eval is limited to setup and inspection.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import { z } from "zod";
import { shellSurfaceSchema } from "./shell-manifest.mjs";
/** @import * as ZodTypes from "zod" */
import { appCapturePlan } from "./app-capture-plan.mjs";
import { initScript } from "./init-script.mjs";

const collectedSceneSchema = z.looseObject({
  scene: z.string(),
  surfaces: z.record(z.string(), shellSurfaceSchema),
});
/** @typedef {{scene:string,pixelCompare?:boolean,surfaces?:Record<string,ZodTypes.infer<typeof shellSurfaceSchema>>,screenshot?:string|null,desktopScreenshot?:string|null,interactions?:Record<string,unknown>,errors?:string[],appId?:string,appKind?:string,captureMode?:string}} CaptureScene */
/** @typedef {{id:string,label?:string,kind:string,status:string,errors:string[],scene?:string}} AppDisposition */
/** @typedef {{command?:string,detail?:string,phase?:string,error?:string}} CaptureError */

const WIDTH = 1280;
const HEIGHT = 800;
const GPU_ARGS = "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader";
const DEFAULT_USER = "Eric";
const COMMAND_TIMEOUT_MS = 20_000;
/** @type {Record<string,string[]|undefined>} */
const APP_LAUNCH_ARGS = {
  filer: ["/Home"],
  sheet: ["/Home/Visual Regression.sheet"],
  slide: ["/Home/Visual Regression.slide"],
};
/** @type {Record<string,string|undefined>} */
const APP_PRIMARY_WINDOW_LABELS = {
  amp: "Amp",
};
// Linux is a registry app with no window of its own: launching it creates a
// Terminal window whose first tab owns the Linux console. Keep that ownership
// distinction explicit so the app gallery waits for and crops the deterministic
// window that the registry actually launches on both revisions.
/** @type {Record<string,string|undefined>} */
const APP_WINDOW_IDS = {
  linux: "terminal",
};
/** @type {Record<string,string|undefined>} */
const APP_WINDOW_SELECTORS = {
  linux: "[app='terminal'], [data-app='terminal'], .yore-window[app='terminal']",
};
// Some launchers create a primary app window and then asynchronously mount a
// companion. Wait for that companion before choosing/activating the primary,
// otherwise a timing difference can make the two revisions capture different
// focus/stacking states (Linux's installer is the reference case).
/** @type {Record<string,string|undefined>} */
const APP_READY_WINDOW_IDS = {
  linux: "installer",
};

const SELECTORS = {
  taskbar: "#yore-taskbar, yore-taskbar, .yore-surface#yore-taskbar, .yore-taskbar",
  startButton:
    "#yore-start-button, yore-start-button, .yore-surface#yore-start-button, .yore-start-button",
  startMenu: "#yore-start-menu, yore-start-menu, .yore-surface#yore-start-menu, .yore-start-menu",
  quickLaunch: "#yore-quick-launch, .yore-surface#yore-quick-launch, .yore-quick-launch",
  quickItems:
    "#yore-quick-launch [data-id], .yore-quick-launch [data-id], #yore-quick-launch [aria-label], .yore-quick-launch [aria-label], #yore-quick-launch yore-quick-launch-icon, .yore-quick-launch yore-quick-launch-icon",
  quickIcons:
    "#yore-quick-launch [data-id], .yore-quick-launch [data-id], #yore-quick-launch [aria-label], .yore-quick-launch [aria-label], #yore-quick-launch .px-icon, .yore-quick-launch .px-icon, #yore-quick-launch yore-quick-launch-icon, .yore-quick-launch yore-quick-launch-icon",
  tasks: "#yore-tasks, .yore-surface#yore-tasks, .yore-tasks",
  taskButtons:
    "#yore-tasks [id^='yore-task-button-'], .yore-tasks [id^='yore-task-button-'], yore-task-button",
  clock: "#yore-clock, yore-clock, .yore-surface#yore-clock, .yore-clock",
  desktopPager: "#yore-desktop-pager, .yore-surface#yore-desktop-pager, .yore-desktop-pager",
  desktopCells:
    "#yore-desktop-pager [aria-label^='Desktop '], .yore-desktop-pager [aria-label^='Desktop '], [aria-label^='Desktop '][aria-checked]",
  showDesktop:
    "#yore-show-desktop, yore-show-desktop, .yore-surface#yore-show-desktop, .yore-show-desktop",
  contextMenu: ".yore-context-menu, .yore-surface[role='menu'], [data-yore-recipe='menu']",
  butler:
    "[app='butler'], [data-app='butler'], .yore-window[app='butler'], .yore-surface[app='butler']",
  butlerChevron:
    "[app='butler'] .px-chevron-right, [data-app='butler'] .px-chevron-right, .yore-window[app='butler'] .px-chevron-right, [app='butler'] .px-arrow-right",
  toolbar: "[role='toolbar'], .yore-toolbar, [style*='min-height: 30px'][style*='border-bottom']",
  toolbarApp: "[app='beacon'], [data-app='beacon'], .yore-window[app='beacon']",
  quickLook: ".yore-surface#yore-quick-look, .yore-ql-backdrop",
  quickLookPanel: "[data-pc-visual-quick-look-panel]",
  quickLookContent: "[data-pc-visual-quick-look-content]",
};

const STYLE_KEYS = [
  "display",
  "visibility",
  "opacity",
  "position",
  "boxSizing",
  "backgroundColor",
  "color",
  "borderTopColor",
  "borderRightColor",
  "borderBottomColor",
  "borderLeftColor",
  "borderTopWidth",
  "borderRightWidth",
  "borderBottomWidth",
  "borderLeftWidth",
  "fontFamily",
  "fontSize",
  "lineHeight",
  "letterSpacing",
  "alignItems",
  "justifyContent",
  "gap",
  "padding",
  "margin",
  "transform",
];

/** @param {string} message @returns {never} */
function usage(message) {
  throw new Error(
    `${message}\nUsage: bun scripts/visual/capture-shell.mjs --url URL --out DIR --session SESSION [--user NAME] [--apps ID[,ID...]|all] [--scenes all|apps|secondary]`,
  );
}

/** @param {string[]} argv */
function parseArgs(argv) {
  /** @type {Record<string, string | undefined>} */
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) usage(`Unexpected argument: ${String(token)}`);
    const key = token.slice(2);
    if (key === "help") {
      console.log(
        "Usage: capture-shell.mjs --url URL --out DIR --session SESSION [--user NAME] [--apps ID[,ID...]|all] [--scenes all|apps|secondary]",
      );
      process.exit(0);
    }
    const value = argv[++i];
    if (!value || value.startsWith("--")) usage(`Missing value for --${key}`);
    args[key] = value;
  }
  if (!args.url) usage("--url is required");
  if (!args.out) usage("--out is required");
  if (!args.session) usage("--session is required");
  return args;
}

/** @param {string|undefined} raw */
function appIds(raw) {
  if (!raw) return [];
  const ids = raw
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return [...new Set(ids)];
}

function gitRoot() {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error("capture-shell.mjs must run inside the repository");
  return result.stdout.trim();
}

/** @param {string} root */
function cliPath(root) {
  const cli = join(root, "node_modules", ".bin", "agent-browser");
  if (!existsSync(cli)) {
    throw new Error("agent-browser is not installed locally; run `bun install` first");
  }
  return cli;
}

/** @param {string} raw @param {string} user */
function targetUrl(raw, user) {
  const url = new URL(raw);
  url.searchParams.set("user", user);
  url.searchParams.set("saver", "0");
  url.searchParams.set("welcome", "0");
  return url.href;
}

function freezeScript() {
  return `(() => {
  const css = document.createElement("style");
  css.dataset.pcVisualFreeze = "1";
  css.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
  (document.head || document.documentElement).append(css);
  const visit = (root) => {
    for (const element of root.querySelectorAll("*")) {
      if (!element.shadowRoot) continue;
      const nested = document.createElement("style");
      nested.dataset.pcVisualFreeze = "1";
      nested.textContent = css.textContent;
      element.shadowRoot.append(nested);
      visit(element.shadowRoot);
    }
  };
  visit(document);
  return true;
})()`;
}

function collectorScript() {
  return `(scene, appTargetSelector = null) => {
  const selectors = ${JSON.stringify(SELECTORS)};
  const styleKeys = ${JSON.stringify(STYLE_KEYS)};
  const walkRoots = (root) => {
    const seen = new Set();
    const pending = [root];
    while (pending.length) {
      const current = pending.pop();
      if (!current || seen.has(current)) continue;
      seen.add(current);
      if (current.shadowRoot) pending.push(current.shadowRoot);
      for (const element of current.querySelectorAll("*")) {
        if (element.shadowRoot) pending.push(element.shadowRoot);
      }
    }
    return [...seen];
  };
  const query = (root, selector) => {
    const found = [];
    for (const current of walkRoots(root)) {
      for (const part of selector.split(",")) {
        try { found.push(...current.querySelectorAll(part.trim())); } catch {}
      }
    }
    return [...new Set(found)];
  };
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    const styles = getComputedStyle(element);
    const computed = {};
    for (const key of styleKeys) computed[key] = styles[key];
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      styles: computed,
    };
  };
  const measure = (selector, root = document) => {
    const elements = query(root, selector);
    return {
      selector,
      count: elements.length,
      boxes: elements.map(box),
    };
  };
  const roots = (selector) => query(document, selector);
  const scoped = (rootSelector, childSelector) => {
    const out = [];
    for (const root of roots(rootSelector)) out.push(...query(root, childSelector));
    return [...new Set(out)];
  };
  const menuRows = (rootSelector) => {
    const out = [];
    for (const root of roots(rootSelector)) {
      for (const element of query(root, "*")) {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (style.cursor !== "pointer" || rect.width < 30 || rect.height < 16) continue;
        if (!element.children.length || element.textContent.trim().length > 90) continue;
        out.push(element);
      }
    }
    return [...new Set(out)];
  };
  const measureElements = (selector, elements) => ({
    selector,
    count: elements.length,
    boxes: elements.map(box),
  });
  const menus = menuRows(selectors.startMenu);
  const contextMenus = menuRows(selectors.contextMenu);
  const menuIcons = scoped(selectors.startMenu, ".px-icon, [data-yore-recipe='icon']");
  const toolbarRoots = roots(selectors.toolbar);
  const toolbarChildren = toolbarRoots.flatMap((root) => [...root.children]);
  const butlerChevrons = roots(selectors.butler).flatMap((root) =>
    query(root, "textarea").flatMap((input) =>
      input.parentElement ? query(input.parentElement, ".px-icon, [data-yore-recipe='icon']") : [],
    ),
  );
  const surfaces = {
    taskbar: measure(selectors.taskbar),
    startButton: measure(selectors.startButton),
    quickLaunch: measure(selectors.quickLaunch),
    quickItems: measure(selectors.quickItems),
    quickIcons: measure(selectors.quickIcons),
    tasks: measure(selectors.tasks),
    taskButtons: measure(selectors.taskButtons),
    clock: measure(selectors.clock),
    desktopPager: measure(selectors.desktopPager),
    desktopCells: measure(selectors.desktopCells),
    showDesktop: measure(selectors.showDesktop),
    startMenu: measure(selectors.startMenu),
    menuRows: measureElements(selectors.startMenu + " rows", menus),
    menuIcons: measureElements(selectors.startMenu + " icons", menuIcons),
    contextMenu: measure(selectors.contextMenu),
    contextRows: measureElements(selectors.contextMenu + " rows", contextMenus),
    butler: measure(selectors.butler),
    butlerChevron: measureElements(selectors.butlerChevron, butlerChevrons),
    toolbarApp: measure(selectors.toolbarApp),
    toolbar: measure(selectors.toolbar),
    toolbarChildren: measureElements(selectors.toolbar + " children", toolbarChildren),
    quickLook: measure(selectors.quickLook),
    quickLookPanel: measure(selectors.quickLookPanel),
    quickLookContent: measure(selectors.quickLookContent),
  };
  if (appTargetSelector) surfaces.appWindow = measure(appTargetSelector);
  return {
    scene,
    viewport: { width: innerWidth, height: innerHeight, devicePixelRatio },
    surfaces,
  };
}`;
}

/** @param {string} raw @returns {unknown} */
function parseJsonOutput(raw) {
  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return raw;
  }
  for (let i = 0; i < 4; i++) {
    if (!value || typeof value !== "object") break;
    if (Object.hasOwn(value, "data") && "data" in value) value = value.data;
    else if (Object.hasOwn(value, "result") && "result" in value) value = value.result;
    else break;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {}
  }
  return value;
}

/** @param {string} cli @param {string} session @param {CaptureError[]} errors */
function makeRunner(cli, session, errors) {
  /** @param {string[]} args @param {{optional?:boolean}} [options] */
  const run = (args, { optional = false } = {}) => {
    const result = spawnSync(cli, ["--session", session, ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      timeout: COMMAND_TIMEOUT_MS,
    });
    if (result.status === 0) return result.stdout.trim();
    const detail = (result.stderr || result.stdout || `exit ${String(result.status)}`).trim();
    if (optional) {
      errors.push({ command: args.join(" "), detail });
      return null;
    }
    throw new Error(`agent-browser ${args.join(" ")} failed: ${detail}`);
  };
  /** @param {string} expression @param {{optional?:boolean}} [options] */
  const evaluate = (expression, options) => {
    const raw = run(["--json", "eval", expression], options);
    return raw == null ? null : parseJsonOutput(raw);
  };
  return { run, evaluate };
}

/** @param {number} milliseconds */
function sleep(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = gitRoot();
  const cli = cliPath(root);
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  /** @type {CaptureError[]} */
  const errors = [];
  const runner = makeRunner(cli, args.session, errors);
  const tempRoot = mkdtempSync(join(tmpdir(), "pc-agent-browser-"));
  const initPath = join(tempRoot, "init.js");
  writeFileSync(initPath, initScript());
  /** @type {{schemaVersion:number,viewport:{width:number,height:number},scenes:Record<string,CaptureScene|undefined>,apps:Record<string,AppDisposition|undefined>,errors:CaptureError[],appInventory?:Record<string,unknown>}} */
  const manifest = {
    schemaVersion: 1,
    viewport: { width: WIDTH, height: HEIGHT },
    scenes: {},
    apps: {},
    errors,
  };
  const url = targetUrl(args.url, args.user || DEFAULT_USER);
  const allAppsRequested = args.apps?.trim().toLowerCase() === "all";
  let requestedApps = appIds(args.apps).filter((id) => id.toLowerCase() !== "all");
  const scenes = args.scenes || "all";
  if (scenes !== "all" && scenes !== "apps" && scenes !== "secondary")
    usage(`Unknown scene set: ${scenes}`);
  if (scenes === "apps" && requestedApps.length === 0) {
    if (!allAppsRequested) usage("--scenes apps requires --apps");
  }
  const appWindowMarker = "[data-pc-visual-app-window]";
  const clearPageErrors = () =>
    runner.evaluate(
      `(()=>{const errors=globalThis.__pcVisualPageErrors;if(!Array.isArray(errors))return false;errors.length=0;return true})()`,
      { optional: true },
    );
  const takePageErrors = () => {
    const errors = runner.evaluate(
      `(()=>{const errors=globalThis.__pcVisualPageErrors;if(!Array.isArray(errors))return [];return errors.splice(0,errors.length)})()`,
      { optional: true },
    );
    return Array.isArray(errors) ? z.array(z.string()).parse(errors) : [];
  };

  /** @param {string} name @param {string|null} [target]
   * @param {(()=>unknown)|null} [action]
   * @param {boolean} [optional] @param {string|null} [targetSurfaceSelector] @param {boolean} [pixelCompare] @returns {Promise<CaptureScene|null>} */
  const capture = async (
    name,
    target,
    action,
    optional = false,
    targetSurfaceSelector = null,
    pixelCompare = true,
  ) => {
    const sceneErrors = [];
    try {
      clearPageErrors();
      const actionResult = action ? await action() : null;
      await sleep(120);
      const fullPath = join(out, `${name}__desktop.png`);
      const desktopResult = runner.run(["screenshot", fullPath], { optional });
      const desktopCaptured = desktopResult !== null;
      let targetCaptured = false;
      if (target) {
        const present = runner.evaluate(
          `Boolean(document.querySelector(${JSON.stringify(target)}))`,
          { optional: true },
        );
        if (present) {
          const targetResult = runner.run(["screenshot", target, join(out, `${name}.png`)], {
            optional,
          });
          targetCaptured = targetResult !== null;
          if (!targetCaptured) sceneErrors.push(`target screenshot failed: ${target}`);
        } else {
          sceneErrors.push(`target not present: ${target}`);
        }
      }
      const collected = runner.evaluate(
        `(${collectorScript()})(${JSON.stringify(name)}, ${JSON.stringify(targetSurfaceSelector)})`,
        { optional },
      );
      /** @type {CaptureScene|null} */
      const scene = collected ? collectedSceneSchema.parse(collected) : null;
      for (const error of takePageErrors()) sceneErrors.push(`pageerror: ${error}`);
      if (scene) {
        scene.screenshot = targetCaptured ? `${name}.png` : null;
        scene.desktopScreenshot = desktopCaptured ? `${name}__desktop.png` : null;
        scene.pixelCompare = pixelCompare;
        if (actionResult && typeof actionResult === "object")
          scene.interactions = z.record(z.string(), z.unknown()).parse(actionResult);
        scene.errors = sceneErrors;
        manifest.scenes[name] = scene;
      } else {
        sceneErrors.push("scene collector unavailable");
        manifest.scenes[name] = { scene: name, pixelCompare, errors: sceneErrors };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sceneErrors.push(message);
      for (const pageError of takePageErrors()) sceneErrors.push(`pageerror: ${pageError}`);
      manifest.scenes[name] = { scene: name, pixelCompare, errors: sceneErrors };
      if (!optional) throw error;
    }
    return manifest.scenes[name];
  };

  /** @param {string} expression @param {boolean} [optional] */
  const waitFor = (expression, optional = false) =>
    runner.run(["wait", "--fn", expression], { optional });
  const waitForReady = () =>
    waitFor(
      `Boolean(document.querySelector(${JSON.stringify(SELECTORS.taskbar)})) && Boolean(document.querySelector(${JSON.stringify(SELECTORS.clock)})) && (!document.fonts || document.fonts.status === "loaded")`,
    );
  /** @param {string} selector */
  const click = (selector) => runner.run(["click", selector]);
  /** @param {string} id */
  const appWindowVisibleExpression = (id) =>
    APP_WINDOW_SELECTORS[id]
      ? `(()=>{const selector=${JSON.stringify(APP_WINDOW_SELECTORS[id])};return [...document.querySelectorAll(selector)].some((element)=>{const style=getComputedStyle(element),rect=element.getBoundingClientRect();return style.display!=="none"&&style.visibility!=="hidden"&&style.opacity!=="0"&&rect.width>0&&rect.height>0&&!element.classList.contains("minimized")})})()`
      : `(async()=>{const m=await import("/sdk/system/apps.ts");return typeof m.isAppWindowVisible==="function"?m.isAppWindowVisible(${JSON.stringify(id)}):m.appWindows(${JSON.stringify(id)}).length>0;})()`;
  /** @param {string} id */
  const activateAppWindow = (id) =>
    evalPage(
      `(async()=>{const [m,wm]=await Promise.all([import("/sdk/system/apps.ts"),import("/sdk/system/windows/internal/index.ts")]);const windowId=${JSON.stringify(APP_WINDOW_IDS[id] || id)};const windows=m.appWindows(windowId);const target=windows.find((window)=>{if(typeof window.frameState==="function"){const state=window.frameState();return state.visible&&!state.minimized;}return !window.classList?.contains("minimized");})||windows.at(-1);if(!target)return false;wm.activateWindow(target);return true;})()`,
    );
  /** @param {string} id */
  const waitForAppWindowVisible = (id) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (evalPage(appWindowVisibleExpression(id))) return;
      runner.run(["wait", "50"]);
    }
    throw new Error(`app window did not become active: ${id}`);
  };
  /** @param {string} id */
  const appWindowStateExpression = (id) =>
    `(async()=>{const m=await import("/sdk/system/apps.ts");return m.appWindows(${JSON.stringify(APP_WINDOW_IDS[id] || id)}).map((window)=>{if(typeof window.frameState==="function"&&typeof window.frame==="function")return {frame:window.frame(),state:window.frameState()};const rect=window.getBoundingClientRect?.();return {className:window.className,rect:rect?{x:rect.x,y:rect.y,width:rect.width,height:rect.height}:null};});})()`;
  /** @param {string} id */
  const waitForStableAppWindow = (id) => {
    let previous = null;
    let stableSamples = 0;
    for (let attempt = 0; attempt < 100; attempt++) {
      const current = JSON.stringify(evalPage(appWindowStateExpression(id)));
      if (current === previous) stableSamples++;
      else stableSamples = 0;
      if (stableSamples >= 2) return;
      previous = current;
      runner.run(["wait", "50"]);
    }
    throw new Error(`app window did not reach a stable resting state: ${id}`);
  };
  /** @param {string} selector */
  const hoverOne = (selector) => {
    const pointValue = evalPage(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
    if (!pointValue) throw new Error(`hover target not found: ${selector}`);
    const point = z.looseObject({ x: z.number(), y: z.number() }).parse(pointValue);
    runner.run(["mouse", "move", String(Math.round(point.x)), String(Math.round(point.y))]);
  };
  const movePointerAway = () => runner.run(["mouse", "move", String(WIDTH / 2), "40"]);
  /** @param {string} expression @param {{optional?:boolean}} [options] */
  const evalPage = (expression, options) => runner.evaluate(expression, options);
  const closeMenus = () => {
    runner.run(["press", "Escape"], { optional: true });
    runner.run(["press", "Escape"], { optional: true });
    runner.evaluate(
      `(async()=>{try{const m=await import("/shell/taskbar/start-menu.ts");m.closeStartMenu();}catch{}})()`,
      { optional: true },
    );
  };
  const closeQuickLook = () => {
    evalPage(
      `(async()=>{try{const m=await import("/shell/file-manager/quick-look.ts");m.closeQuickLook();return true}catch{return false}})()`,
      { optional: true },
    );
    waitFor(`!Boolean(document.querySelector(${JSON.stringify(SELECTORS.quickLook)}))`, true);
  };
  /** @param {string} id @param {string[]} [appArgs] */
  const openApp = (id, appArgs = []) =>
    evalPage(
      `(async()=>{const m=await import("/sdk/system/apps.ts");await m.openApp(${JSON.stringify(id)},...${JSON.stringify(appArgs)});return true})()`,
    );
  /** @param {string} id */
  const killApp = (id) =>
    evalPage(
      `(async()=>{const m=await import("/sdk/system/apps.ts");await m.killApp(${JSON.stringify(id)});return true})()`,
    );
  /** @param {string} id */
  const stopApp = (id) =>
    evalPage(
      `(async()=>{const m=await import("/sdk/system/apps.ts");m.stopApp(${JSON.stringify(id)});return true})()`,
    );
  const appInventory = () =>
    z
      .array(z.looseObject({ id: z.string(), label: z.string(), kind: z.string() }))
      .parse(
        evalPage(
          `(async()=>{const m=await import("/sdk/system/apps.ts");return Object.entries(m.APPS).map(([id,entry])=>({id,label:entry.label,kind:entry.kind}));})()`,
        ),
      );
  /** @param {string} id */
  const appActiveExpression = (id) =>
    `(async()=>{const m=await import("/sdk/system/apps.ts");return m.isAppActive(${JSON.stringify(id)});})()`;
  /** @param {string} id */
  const waitForAppActive = (id) => {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (evalPage(appActiveExpression(id))) return;
      runner.run(["wait", "50"]);
    }
    throw new Error(`visual app did not become active: ${id}`);
  };
  /** @param {string} id @param {boolean} [mark] */
  const visibleAppWindowExpression = (id, mark = false) =>
    APP_WINDOW_SELECTORS[id]
      ? `(()=>{
      const selector=${JSON.stringify(APP_WINDOW_SELECTORS[id])};
      const candidates=[...document.querySelectorAll(selector)];
      const visibleCandidates=candidates.filter((element)=>{
        const style=getComputedStyle(element), rect=element.getBoundingClientRect();
        return style.display!=="none"&&style.visibility!=="hidden"&&style.opacity!=="0"&&rect.width>0&&rect.height>0&&!element.classList.contains("minimized");
      });
      const visible=visibleCandidates.at(-1);
      ${mark ? `if(visible){for(const element of document.querySelectorAll("[data-pc-visual-app-window]"))element.removeAttribute("data-pc-visual-app-window");visible.setAttribute("data-pc-visual-app-window","1");}` : ""}
      return Boolean(visible);
    })()`
      : `(()=>{
      const appId=${JSON.stringify(id)};
      const preferredLabel=${JSON.stringify(APP_PRIMARY_WINDOW_LABELS[id] || null)};
      const candidates=[...document.querySelectorAll("[app],[data-app]")]
        .filter((element)=>element.getAttribute("app")===appId||element.getAttribute("data-app")===appId)
        .filter((element)=>!element.parentElement?.closest("[app],[data-app]"));
      const visibleCandidates=candidates.filter((element)=>{
        const style=getComputedStyle(element), rect=element.getBoundingClientRect();
        return style.display!=="none"&&style.visibility!=="hidden"&&style.opacity!=="0"&&rect.width>0&&rect.height>0;
      });
      const visible=visibleCandidates.find((element)=>element.getAttribute("label")===preferredLabel)||visibleCandidates[0];
      ${mark ? `if(visible){for(const element of document.querySelectorAll("[data-pc-visual-app-window]"))element.removeAttribute("data-pc-visual-app-window");visible.setAttribute("data-pc-visual-app-window","1");}` : ""}
      return Boolean(visible);
    })()`;
  const clearAppWindowMarker = () =>
    runner.evaluate(
      `(()=>{for(const element of document.querySelectorAll("[data-pc-visual-app-window]"))element.removeAttribute("data-pc-visual-app-window");return true})()`,
      { optional: true },
    );
  const preparePage = () => {
    runner.evaluate(freezeScript());
    waitForReady();
    evalPage(`(async()=>{await import("/shell/main.ts");return true})()`);
    runner.run(["wait", "500"]);
    evalPage(
      `(async()=>{const identity=await import("/sdk/system/neighbors/identity.ts");await identity.setHostname("VISUAL-PC");return true})()`,
    );
  };
  const waitForStartupTransients = () =>
    waitFor(
      `![...document.querySelectorAll("*")].some((element)=>{const style=getComputedStyle(element);return style.position==="fixed"&&style.zIndex==="9000"&&style.right==="12px"&&style.bottom==="44px"&&element.childElementCount>0})`,
      true,
    );
  const openRichContextMenu = () =>
    evalPage(`(async()=>{
      const [{ openContextMenu }, toolkit, { desktopEnvironment }] = await Promise.all([
        import("/sdk/gui/menu.ts"),
        import("/sdk/gui/toolkit.ts"),
        import("/sdk/system/environment/internal/ui-environment.ts"),
      ]);
      const icon = (name) =>
        typeof toolkit.Widget.prototype.semantics === "function"
          ? new toolkit.Icon(name)
          : "px-" + name;
      openContextMenu(420, 320, [
        { label: "Open With", icon: icon("apps"), items: [
          { label: "Text Editor", icon: icon("edit") },
          { label: "Browser", icon: icon("browser") },
        ] },
        { label: "Properties", icon: icon("info-box") },
        { separator: true },
        { label: "Unavailable", icon: icon("close"), disabled: true },
      ], desktopEnvironment());
      return true;
    })()`);
  const markQuickLookParts = () =>
    evalPage(`(()=>{
      const surface=document.querySelector(${JSON.stringify(SELECTORS.quickLook)});
      const panel=surface?.shadowRoot?.firstElementChild;
      if (!panel) return false;
      panel.setAttribute("data-pc-visual-quick-look-panel", "");
      const content=panel.children[1];
      if (content) content.setAttribute("data-pc-visual-quick-look-content", "");
      return Boolean(content);
    })()`);

  // Secondary windows are opened one at a time on a fresh page. The marker is
  // deliberately attached to the frame in light DOM, so the target crop and
  // the lifecycle check work for both toolkit and dialog windows.
  const secondaryMarker = "[data-pc-visual-secondary-window]";
  const markNewestSecondaryWindow = (selector = ".yore-window") =>
    evalPage(`(()=>{
      const candidates=[...document.querySelectorAll(${JSON.stringify(selector)})].filter((el)=>{
        const style=getComputedStyle(el),rect=el.getBoundingClientRect();
        return style.display!=="none"&&style.visibility!=="hidden"&&style.opacity!=="0"&&rect.width>0&&rect.height>0;
      });
      const target=candidates.at(-1);
      if(!target)return false;
      for(const el of document.querySelectorAll(${JSON.stringify(secondaryMarker)}))el.removeAttribute("data-pc-visual-secondary-window");
      target.setAttribute("data-pc-visual-secondary-window","1");
      return true;
    })()`);
  const secondaryInfoSchema = z
    .looseObject({
      visible: z.boolean(),
      active: z.boolean(),
      rect: z.looseObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
    })
    .nullable();
  const pointSchema = z.looseObject({ x: z.number(), y: z.number() }).nullable();
  const secondaryInfo = () =>
    secondaryInfoSchema.parse(
      evalPage(`(()=>{
      const el=document.querySelector(${JSON.stringify(secondaryMarker)});
      if(!el)return null;
      const rect=el.getBoundingClientRect();
      let active=document.activeElement===el||el.classList.contains("active");
      let current=el;
      while(current?.shadowRoot?.activeElement){
        active=true;
        current=current.shadowRoot.activeElement;
      }
      return {visible:getComputedStyle(el).visibility!=="hidden"&&rect.width>0&&rect.height>0,active,rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height}};
    })()`),
    );
  const secondaryPoint = (edge = "center") =>
    pointSchema.parse(
      evalPage(`(()=>{
      const el=document.querySelector(${JSON.stringify(secondaryMarker)});if(!el)return null;
      const r=el.getBoundingClientRect();
      const p=${JSON.stringify(edge)}==="resize"?{x:r.right-4,y:r.bottom-4}:{x:r.left+r.width/2,y:r.top+12};
      return {x:Math.round(p.x),y:Math.round(p.y)};
    })()`),
    );
  const waitForSecondaryGeometry = async () => {
    let previous = null;
    let stableSamples = 0;
    for (let attempt = 0; attempt < 40; attempt++) {
      const current = secondaryInfo();
      const geometry = current ? JSON.stringify(current.rect) : null;
      if (geometry && geometry === previous) stableSamples++;
      else stableSamples = 0;
      if (stableSamples >= 3) return current;
      previous = geometry;
      await sleep(50);
    }
    return secondaryInfo();
  };
  const centerModalSecondary = async () => {
    const centered = await evalPage(`(async()=>{
      const peer=(await fetch("/sdk/platform/renderer/dom/window.ts",{method:"HEAD"})).ok ? "/sdk/platform/renderer/dom/window.ts" : "/sdk/platform/window.ts";
      const [platform,wm]=await Promise.all([import(peer),import("/sdk/system/windows/internal/index.ts")]);
      const frame=document.querySelector(${JSON.stringify(secondaryMarker)});
      const handle=platform.windowAt(frame);
      if(!handle)return false;
      const area=wm.workingArea(),rect=handle.frame();
      handle.setFrame({left:Math.max(area.left,(area.width-rect.width)/2+area.left),top:Math.max(area.top,(area.height-rect.height)/2+area.top)});
      return true;
    })()`);
    if (!centered) throw new Error("modal secondary window could not be centered");
    await waitForSecondaryGeometry();
  };
  /** @param {{x:number,y:number}|null} from @param {number} dx @param {number} dy */
  const pointerDrag = (from, dx, dy) => {
    if (!from) return false;
    runner.run(["mouse", "move", String(from.x), String(from.y)]);
    runner.run(["mouse", "down"]);
    runner.run(["mouse", "move", String(from.x + dx), String(from.y + dy)]);
    runner.run(["mouse", "up"]);
    return true;
  };
  const interactSecondary = async ({
    drag = false,
    resize = false,
    keyboard = true,
    modal = false,
  } = {}) => {
    const before = secondaryInfo();
    if (!before?.visible) throw new Error("secondary window did not paint");
    const checks = { visible: true, focused: false, before: before.rect };
    if (modal) {
      checks.modal = Boolean(
        await evalPage(
          `(async()=>{try{const m=await import("/sdk/platform/renderer/dom/dialog-host.ts");return m.dialogPolicyState().modalOpen}catch{return Boolean(document.querySelector("dialog[open],.yore-modal-host,.yore-dialog-sheet-dim"))}})()`,
        ),
      );
      if (!checks.modal) throw new Error("secondary dialog did not register modal policy");
    }
    // The click and key press go through agent-browser, exercising the actual
    // pointer/keyboard path instead of invoking widget handlers in eval.
    runner.run(["click", secondaryMarker]);
    if (keyboard) runner.run(["press", "Tab"], { optional: true });
    await waitForSecondaryGeometry();
    checks.focused = Boolean(secondaryInfo()?.active);
    if (drag) {
      pointerDrag(secondaryPoint(), 24, 18);
      await waitForSecondaryGeometry();
      const after = secondaryInfo();
      checks.dragged = Boolean(
        after && (after.rect.x !== before.rect.x || after.rect.y !== before.rect.y),
      );
    }
    if (resize) {
      const resizeBefore = secondaryInfo();
      pointerDrag(secondaryPoint("resize"), 24, 16);
      await waitForSecondaryGeometry();
      const after = secondaryInfo();
      checks.resized = Boolean(
        resizeBefore &&
        after &&
        (after.rect.width !== resizeBefore.rect.width ||
          after.rect.height !== resizeBefore.rect.height),
      );
    }
    return checks;
  };
  const reloadSecondaryPage = () => {
    runner.run(["open", url]);
    preparePage();
    waitForStartupTransients();
  };
  /** @param {string|undefined} app */
  const closeSecondary = async (app) => {
    runner.run(["press", "Escape"], { optional: true });
    runner.run(["wait", "180"], { optional: true });
    let closed = !evalPage(`Boolean(document.querySelector(${JSON.stringify(secondaryMarker)}))`, {
      optional: true,
    });
    if (!closed) {
      runner.run(["click", `${secondaryMarker} .yore-close`], { optional: true });
      runner.run(["wait", "180"], { optional: true });
      closed = !evalPage(`Boolean(document.querySelector(${JSON.stringify(secondaryMarker)}))`, {
        optional: true,
      });
    }
    if (!closed) {
      evalPage(
        `(async()=>{try{const a=await import("/sdk/system/windows.ts");const frame=document.querySelector(${JSON.stringify(secondaryMarker)});if(!frame)return false;let target=frame;try{const w=await import("/sdk/platform/renderer/dom/window.ts");target=w.windowAt?.(frame)||frame}catch{}return await a.closeWindow(target)}catch{return false}})()`,
        { optional: true },
      );
      runner.run(["wait", "180"], { optional: true });
      closed = !evalPage(`Boolean(document.querySelector(${JSON.stringify(secondaryMarker)}))`, {
        optional: true,
      });
    }
    if (!closed && app) {
      evalPage(
        `(async()=>{try{const m=await import("/sdk/system/apps.ts");await m.killApp(${JSON.stringify(app)});return true}catch{return false}})()`,
        { optional: true },
      );
      runner.run(["wait", "180"], { optional: true });
      closed = !evalPage(`Boolean(document.querySelector(${JSON.stringify(secondaryMarker)}))`, {
        optional: true,
      });
    }
    return Promise.resolve(closed);
  };
  const secondaryScenes = [
    {
      name: "secondary-properties",
      app: "properties",
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const [v,p]=await Promise.all([import("/sdk/system/files.ts"),import("/shell/file-manager/properties-window.ts")]);const entry=await v.stat("/Home/Documents")||await v.stat("/Home");if(!entry)return false;entry.modifiedAt=Date.UTC(2003,8,1,9,0,0);await p.showProperties(entry);return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow())
          throw new Error("Properties window unavailable");
      },
      interact: () => interactSecondary({ drag: true, resize: true }),
    },
    {
      name: "secondary-run",
      app: "run",
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const m=await import("/shell/run-dialog.ts");await m.openRunDialog("https://example.com");return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow(".yore-window[app='run']"))
          throw new Error("Run dialog unavailable");
      },
      interact: () => interactSecondary(),
    },
    {
      name: "secondary-run-suggestions",
      app: "run",
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const m=await import("/shell/run-dialog.ts");await m.openRunDialog();return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow(".yore-window[app='run']"))
          throw new Error("Run dialog unavailable");
        runner.run(["wait", "100"]);
        runner.run(["keyboard", "type", "te"]);
        runner.run(["wait", "250"]);
      },
      interact: () => interactSecondary(),
    },
    {
      name: "secondary-file-picker",
      app: "dialog",
      modal: true,
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const m=await import("/sdk/system/dialog/internal/file-picker.ts");m.pickPath({title:"Choose a file",startPath:"/Home"});return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow(".yore-window.yore-dialog-resizable"))
          throw new Error("File picker unavailable");
      },
      ready: async () => {
        // The picker mounts its retained folder view before the VFS listing
        // arrives. Waiting only for frame geometry can capture the valid but
        // blank first paint, and the two comparison sessions then disagree.
        const listingReady = `(()=>{
          const walk=(root)=>{
            for(const el of root.querySelectorAll("*")){
              const text=el.textContent?.trim();
              if(text==="Desktop"||text==="Documents"||text==="Trash")return true;
              if(el.shadowRoot&&walk(el.shadowRoot))return true;
            }
            return false;
          };
          return walk(document);
        })()`;
        for (let attempt = 0; attempt < 40; attempt++) {
          if (evalPage(listingReady)) return;
          await sleep(100);
        }
        throw new Error("file picker listing did not become ready");
      },
      interact: () => interactSecondary({ modal: true }),
    },
    {
      name: "secondary-dialog-alert",
      app: "dialog",
      modal: true,
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const m=await import("/sdk/system/dialog.ts");m.alertDialog("Your changes have been saved.",{title:"Saved"});return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow(".yore-window.yore-dialog"))
          throw new Error("Alert dialog unavailable");
      },
      interact: () => interactSecondary({ modal: true }),
    },
    {
      name: "secondary-dialog-confirm",
      app: "dialog",
      modal: true,
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const m=await import("/sdk/system/dialog.ts");m.confirmDialog("Move this item to the Trash?",{title:"Confirm"});return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow(".yore-window.yore-dialog"))
          throw new Error("Confirm dialog unavailable");
      },
      interact: () => interactSecondary({ modal: true }),
    },
    {
      name: "secondary-dialog-prompt",
      app: "dialog",
      modal: true,
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const m=await import("/sdk/system/dialog.ts");m.promptDialog("New name:",{title:"Rename",defaultValue:"untitled.txt"});return true})()`,
        );
        if (!opened || !markNewestSecondaryWindow(".yore-window.yore-dialog"))
          throw new Error("Prompt dialog unavailable");
      },
      interact: () => interactSecondary({ modal: true }),
    },
    {
      name: "secondary-mail-compose",
      app: "mail",
      open: async () => {
        const opened = await evalPage(
          `(async()=>{const r=await import("/sdk/system/apps.ts");const mail=await r.loadAppModule("mail");await mail.openCompose({to:"a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2",toName:"Ada Lovelace",subject:"Lunch Thursday?",body:"Are you free around noon?"});return true})()`,
        );
        if (
          !opened ||
          !markNewestSecondaryWindow(".yore-window[app='mail'],.yore-window[data-app='mail']")
        )
          throw new Error("Mail compose window unavailable");
      },
      interact: () => interactSecondary({ drag: true }),
    },
    {
      name: "secondary-calendar-editor",
      app: "calendar",
      open: async () => {
        const opened = await evalPage(`(async()=>{
          const [{mountToolkitWindow},{createEditorDriver},{buildCalendarEditorView}]=await Promise.all([import("/sdk/system/windows/toolkit-app.ts"),import("/apps/calendar/calendar-editor-window.ts"),import("/apps/calendar/editor-view.ts")]);
          const start=new Date(2003,7,31,9,0,0,0).getTime();
          const seed={id:null,title:"",location:"",notes:"",category:"personal",allDay:false,dtStart:start,dtEnd:start+60*60*1000,recur:null,exdates:[],overrides:{},attendees:[]};
          let driver;
          const mounted=await mountToolkitWindow({app:"calendar",title:"calendar-editor:visual",label:"NEW EVENT",utility:true,minimized:true,noMaximize:true,minWidth:460,minHeight:420,isolated:true,width:520,height:620},(chrome)=>{
            if(createEditorDriver.length>1){const view=buildCalendarEditorView(chrome,{isNew:true,onSave:()=>{},onCancel:()=>{},onDelete:()=>{}});if(typeof view.withFormHost==="function")view.withFormHost((host)=>{driver=createEditorDriver(host,seed)});return view;}
            driver=createEditorDriver(seed);return buildCalendarEditorView(chrome,{form:driver.root,isNew:true,onSave:()=>{},onCancel:()=>{},onDelete:()=>{}});
          });
          (await import("/sdk/system/windows.ts")).showWindowGroup(mounted.win);return true;
        })()`);
        if (
          !opened ||
          !markNewestSecondaryWindow(
            ".yore-window[app='calendar'],.yore-window[data-app='calendar']",
          )
        )
          throw new Error("Calendar editor unavailable");
      },
      interact: () => interactSecondary({ drag: true, resize: true }),
    },
  ];
  /** @param {(typeof secondaryScenes)[number]} spec */
  const captureSecondary = async (spec) => {
    const scene = await capture(
      spec.name,
      secondaryMarker,
      async () => {
        reloadSecondaryPage();
        await spec.open();
        if (spec.ready) await spec.ready();
        // Let deferred stylesheet adoption, focus, and entrance transitions
        // reach their final layout before stability polling begins.
        runner.run(["wait", "250"]);
        await waitForSecondaryGeometry();
        if (spec.modal) await centerModalSecondary();
        return await spec.interact();
      },
      true,
      secondaryMarker,
      true,
    );
    clearPageErrors();
    const closed = await closeSecondary(spec.app);
    const cleanupErrors = takePageErrors().map((error) => `pageerror: ${error}`);
    if (scene) {
      scene.interactions ??= {};
      scene.interactions.lifecycle = { closed };
      if (!closed)
        scene.errors = [
          ...(scene.errors || []),
          "secondary window remained open after Escape/cleanup",
        ];
      if (cleanupErrors.length) scene.errors = [...(scene.errors || []), ...cleanupErrors];
    }
  };

  try {
    runner.run(["--args", GPU_ARGS, "--init-script", initPath, "open", "about:blank"]);
    runner.run(["set", "viewport", String(WIDTH), String(HEIGHT)]);
    runner.run(["open", url]);
    preparePage();
    if (scenes !== "secondary" && allAppsRequested) {
      const inventory = appInventory();
      if (!Array.isArray(inventory)) throw new Error("page app registry returned no app inventory");
      requestedApps = inventory.map((entry) => entry.id);
      manifest.appInventory = {
        source: "page app registry",
        requested: "all",
        count: inventory.length,
      };
      for (const entry of inventory) {
        manifest.apps[entry.id] = {
          id: entry.id,
          label: entry.label,
          kind: entry.kind,
          status: "fail",
          errors: ["capture not completed"],
        };
      }
    } else if (scenes !== "secondary" && requestedApps.length) {
      const inventory = appInventory();
      manifest.appInventory = {
        source: "page app registry",
        requested: "selected",
        count: Array.isArray(inventory) ? inventory.length : 0,
        selectedCount: requestedApps.length,
      };
      const entries = new Map(
        Array.isArray(inventory) ? inventory.map((entry) => [entry.id, entry]) : [],
      );
      for (const id of requestedApps) {
        const entry = entries.get(id);
        manifest.apps[id] = entry
          ? { ...entry, status: "fail", errors: ["capture not completed"] }
          : {
              id,
              kind: "unknown",
              status: "fail",
              errors: ["app id is not present in the page app registry"],
            };
      }
    }
    if (scenes === "all") {
      await capture("cold-desktop");
      await capture("taskbar-cold", SELECTORS.taskbar);

      await capture("start-menu", SELECTORS.startMenu, () => {
        click(SELECTORS.startButton);
        waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.startMenu)}))`);
      });
      await capture(
        "start-menu-submenu",
        SELECTORS.startMenu,
        () => {
          runner.run(["press", "ArrowRight"]);
          runner.run(["wait", "300"]);
        },
        true,
      );
      closeMenus();

      for (const [name, selector] of [
        ["taskbar-start-hover", SELECTORS.startButton],
        ["taskbar-quick-launch-hover", SELECTORS.quickItems],
        ["taskbar-desktop-switcher-hover", SELECTORS.desktopCells],
        ["taskbar-show-desktop-hover", SELECTORS.showDesktop],
      ]) {
        await capture(name, SELECTORS.taskbar, () => {
          hoverOne(selector);
          runner.run(["wait", "400"]);
        });
      }

      await capture("taskbar-calc", SELECTORS.taskbar, () => {
        openApp("calc");
        waitFor(
          `Boolean(document.querySelector("[app='calc'],[data-app='calc'],.yore-window[app='calc']"))`,
        );
        waitFor(`document.querySelectorAll(${JSON.stringify(SELECTORS.taskButtons)}).length >= 1`);
      });
      await capture("taskbar-window-hover", SELECTORS.taskbar, () => {
        hoverOne(SELECTORS.taskButtons);
      });

      await capture("taskbar-rich-context", SELECTORS.contextMenu, () => {
        openRichContextMenu();
        waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.contextMenu)}))`);
        runner.run(["press", "ArrowRight"]);
        // Flyout placement reads the parent menu's transformed rectangle. Wait
        // for both menus and the parent's enter transform to settle so the
        // baseline cannot capture an animation-scaled anchor point.
        waitFor(`(()=>{
          const menus=[...document.querySelectorAll(${JSON.stringify(SELECTORS.contextMenu)})];
          if(menus.length<2)return false;
          const root=menus[0].getBoundingClientRect();
          const flyout=menus[1].getBoundingClientRect();
          return Math.abs(flyout.left-(root.right))<0.25;
        })()`);
      });
      closeMenus();
      killApp("calc");

      await capture(
        "butler",
        SELECTORS.butler,
        () => {
          movePointerAway();
          openApp("butler");
          waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.butler)}))`, true);
          if (!activateAppWindow("butler")) throw new Error("semantic Butler window not found");
          waitForAppWindowVisible("butler");
          waitForStableAppWindow("butler");
        },
        true,
        SELECTORS.butlerChevron,
        false,
      );
      await capture("butler-desktop", null, null, true, null, false);
      killApp("butler");

      // Butler's utility window is always-on-top; reload before Quick Look so
      // its task-button/underlay cannot affect the independent preview scenes.
      runner.run(["open", url]);
      preparePage();
      await capture(
        "sys-quick-look",
        SELECTORS.quickLook,
        () => {
          evalPage(`(async()=>{
            const v=await import("/sdk/system/files.ts");
            const q=await import("/shell/file-manager/quick-look.ts");
            const path="/Home/Documents/Visual Baseline.page";
            await v.write(path,{type:"page",creator:"page",body:"<h1>Visual Baseline</h1><p>Quick Look document preview.</p><p>Deterministic content for visual comparison.</p>"});
            await q.openQuickLook(await v.stat(path));
            return true;
          })()`);
          waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.quickLook)}))`);
          markQuickLookParts();
        },
        true,
      );
      await capture(
        "sys-quick-look-image",
        SELECTORS.quickLook,
        () => {
          evalPage(`(async()=>{
            const v=await import("/sdk/system/files.ts");
            const q=await import("/shell/file-manager/quick-look.ts");
            const path="/Home/Documents/Visual Baseline.svg";
            await v.write(path,{type:"image",creator:"brush",body:"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#d9e7ff"/><circle cx="60" cy="60" r="36" fill="#335d9b"/><path d="M120 30h90v60h-90z" fill="#f4c95d"/></svg>')});
            await q.openQuickLook(await v.stat(path));
            return true;
          })()`);
          waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.quickLook)}))`);
          markQuickLookParts();
        },
        true,
      );
      closeQuickLook();
      closeMenus();

      // Butler may leave package-setup notification state in the current
      // document while its model is warming. Reload before the independent
      // Beacon scene so its toolbar content cannot inherit that transient UI.
      runner.run(["open", url]);
      preparePage();
      await capture(
        "toolbar-beacon",
        SELECTORS.toolbarApp,
        () => {
          openApp("beacon");
          waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.toolbarApp)}))`, true);
          waitFor(`Boolean(document.querySelector(${JSON.stringify(SELECTORS.toolbar)}))`, true);
        },
        true,
      );
      if (requestedApps.length) {
        runner.evaluate(
          `(async()=>{const m=await import("/sdk/system/apps.ts");await m.killApp("beacon");return true})()`,
          { optional: true },
        );
      }
    }

    if (scenes === "all" || scenes === "secondary") {
      for (const secondaryScene of secondaryScenes) await captureSecondary(secondaryScene);
    }

    if (scenes === "secondary") requestedApps = [];
    for (const [appIndex, appId] of requestedApps.entries()) {
      if (appIndex > 0) {
        runner.run(["open", url]);
        preparePage();
      }
      waitForStartupTransients();
      const sceneName = `app-${appId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      const disposition = manifest.apps[appId] || {
        id: appId,
        kind: "unknown",
        status: "fail",
        errors: ["capture not completed"],
      };
      manifest.apps[appId] = disposition;
      const plan = appCapturePlan(disposition.kind);
      if (plan.mode === "unsupported") {
        disposition.status = "fail";
        disposition.errors = [`unsupported app kind for visual capture: ${disposition.kind}`];
        continue;
      }
      const launchState = { appStarted: false };
      const volatileButler = appId === "butler";
      const appTarget =
        plan.mode === "window" ? (volatileButler ? SELECTORS.butler : appWindowMarker) : null;
      const appTargetSurface =
        plan.mode === "window"
          ? volatileButler
            ? SELECTORS.butlerChevron
            : appWindowMarker
          : null;
      try {
        const scene = await capture(
          sceneName,
          appTarget,
          () => {
            openApp(appId, APP_LAUNCH_ARGS[appId] || []);
            launchState.appStarted = true;
            // Some apps asynchronously open a package/setup companion during
            // launch. Let that mount first, then select the requested app's
            // primary window so both revisions capture the same surface.
            runner.run(["wait", "500"]);
            if (plan.mode === "window") {
              const readyWindowId = APP_READY_WINDOW_IDS[appId];
              if (readyWindowId) {
                waitForAppWindowVisible(readyWindowId);
                waitForStableAppWindow(readyWindowId);
              }
              waitFor(visibleAppWindowExpression(appId));
              if (!evalPage(visibleAppWindowExpression(appId, true))) {
                throw new Error(`visible top-level window not found for app ${appId}`);
              }
              if (!activateAppWindow(appId)) {
                throw new Error(`semantic app window not found for app ${appId}`);
              }
              waitForAppWindowVisible(appId);
              waitForStableAppWindow(appId);
              const crash = z
                .string()
                .nullable()
                .parse(
                  evalPage(
                    `(()=>{const bsod=document.querySelector("#bsod");if(!bsod)return null;const style=getComputedStyle(bsod);return style.display!=="none"&&style.visibility!=="hidden"?bsod.innerText:null})()`,
                  ),
                );
              if (crash) throw new Error(`desktop crash while opening ${appId}: ${crash}`);
            } else {
              waitForAppActive(appId);
              if (!evalPage(appActiveExpression(appId))) {
                throw new Error(`visual app did not become active: ${appId}`);
              }
            }
            runner.run(["wait", "50"]);
          },
          true,
          appTargetSurface,
          !volatileButler,
        );
        if (scene) {
          scene.appId = appId;
          scene.appKind = disposition.kind;
          scene.captureMode = plan.mode;
        }
        const sceneErrors = scene?.errors ? [...scene.errors] : ["scene was not captured"];
        if (!scene?.desktopScreenshot) sceneErrors.push("desktop screenshot was not captured");
        if (plan.mode === "window" && !scene?.screenshot) {
          sceneErrors.push("window screenshot was not captured");
        }
        disposition.status = sceneErrors.length ? "fail" : "pass";
        disposition.errors = sceneErrors;
        disposition.scene = sceneName;
      } finally {
        if (launchState.appStarted) {
          if (plan.cleanup === "stopApp") stopApp(appId);
          else killApp(appId);
        }
        const cleanupPageErrors = takePageErrors().map((error) => `pageerror: ${error}`);
        if (cleanupPageErrors.length) {
          disposition.status = "fail";
          disposition.errors = [...new Set([...disposition.errors, ...cleanupPageErrors])];
        }
        clearAppWindowMarker();
        await sleep(120);
      }
    }
  } catch (error) {
    errors.push({
      phase: "capture",
      detail: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  } finally {
    writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
    runner.run(["close"], { optional: true });
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await main();
