#!/usr/bin/env node

// Agent-browser-only shell visual capture. This intentionally lives beside the
// old Playwright gallery while that gallery is being retired. All browser
// operations go through the CLI; page eval is limited to setup and inspection.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const WIDTH = 1280;
const HEIGHT = 800;
const GPU_ARGS = "--no-sandbox,--use-angle=swiftshader,--enable-unsafe-swiftshader";
const DEFAULT_USER = "Eric";
const COMMAND_TIMEOUT_MS = 20_000;
const APP_LAUNCH_ARGS = {
  filer: ["/Home"],
  sheet: ["/Home/Visual Regression.sheet"],
  slide: ["/Home/Visual Regression.slide"],
};
const APP_PRIMARY_WINDOW_LABELS = {
  amp: "Amp",
};

const SELECTORS = {
  taskbar: "#yore-taskbar, yore-taskbar, yore-surface#yore-taskbar, .yore-taskbar",
  startButton:
    "#yore-start-button, yore-start-button, yore-surface#yore-start-button, .yore-start-button",
  startMenu: "#yore-start-menu, yore-start-menu, yore-surface#yore-start-menu, .yore-start-menu",
  quickLaunch: "#yore-quick-launch, yore-surface#yore-quick-launch, .yore-quick-launch",
  quickItems:
    "#yore-quick-launch [data-id], .yore-quick-launch [data-id], #yore-quick-launch [aria-label], .yore-quick-launch [aria-label], #yore-quick-launch yore-quick-launch-icon, .yore-quick-launch yore-quick-launch-icon",
  quickIcons:
    "#yore-quick-launch [data-id], .yore-quick-launch [data-id], #yore-quick-launch [aria-label], .yore-quick-launch [aria-label], #yore-quick-launch .px-icon, .yore-quick-launch .px-icon, #yore-quick-launch yore-quick-launch-icon, .yore-quick-launch yore-quick-launch-icon",
  tasks: "#yore-tasks, yore-surface#yore-tasks, .yore-tasks",
  taskButtons:
    "#yore-tasks [id^='yore-task-button-'], .yore-tasks [id^='yore-task-button-'], yore-task-button",
  clock: "#yore-clock, yore-clock, yore-surface#yore-clock, .yore-clock",
  desktopBuzz: "#yore-desktop-buzz, yore-surface#yore-desktop-buzz, .yore-desktop-buzz",
  desktopCells:
    "#yore-desktop-buzz [aria-label^='Desktop '], .yore-desktop-buzz [aria-label^='Desktop '], [aria-label^='Desktop '][aria-checked]",
  showDesktop:
    "#yore-show-desktop, yore-show-desktop, yore-surface#yore-show-desktop, .yore-show-desktop",
  contextMenu: ".yore-context-menu, yore-surface[role='menu'], [data-yore-recipe='menu']",
  butler:
    "[app='butler'], [data-app='butler'], .yore-window[app='butler'], yore-surface[app='butler']",
  butlerChevron:
    "[app='butler'] .px-chevron-right, [data-app='butler'] .px-chevron-right, .yore-window[app='butler'] .px-chevron-right, [app='butler'] .px-arrow-right",
  toolbar: "[role='toolbar'], yore-toolbar, [style*='min-height: 30px'][style*='border-bottom']",
  toolbarApp: "[app='beacon'], [data-app='beacon'], .yore-window[app='beacon']",
  quickLook: "yore-surface#yore-quick-look, .yore-ql-backdrop",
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

function usage(message) {
  throw new Error(
    `${message}\nUsage: bun scripts/visual/capture-shell.mjs --url URL --out DIR --session SESSION [--user NAME] [--apps ID[,ID...]] [--scenes all|apps]`,
  );
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) usage(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    if (key === "help") {
      console.log(
        "Usage: capture-shell.mjs --url URL --out DIR --session SESSION [--user NAME] [--apps ID[,ID...]] [--scenes all|apps]",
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

function cliPath(root) {
  const cli = join(root, "node_modules", ".bin", "agent-browser");
  if (!existsSync(cli)) {
    throw new Error("agent-browser is not installed locally; run `bun install` first");
  }
  return cli;
}

function targetUrl(raw, user) {
  const url = new URL(raw);
  url.searchParams.set("user", user);
  url.searchParams.set("saver", "0");
  url.searchParams.set("welcome", "0");
  return url.href;
}

function initScript() {
  return `(() => {
  const NativeDate = Date;
  const epoch = NativeDate.UTC(2003, 8, 1, 9, 0, 0, 0);
  const started = performance.now();
  class VisualDate extends NativeDate {
    constructor(...args) {
      super(...(args.length ? args : [epoch + performance.now() - started]));
    }
    static now() {
      return epoch + performance.now() - started;
    }
  }
  globalThis.Date = VisualDate;
  let navigationSeed = 0;
  try {
    navigationSeed = Number(sessionStorage.getItem("pc.visual.navigation-seed") || "0");
    sessionStorage.setItem("pc.visual.navigation-seed", String(navigationSeed + 1));
  } catch {}
  let randomState = (0x950c0de ^ Math.imul(navigationSeed + 1, 0x9e3779b9)) >>> 0;
  const randomByte = () => {
    randomState ^= randomState << 13;
    randomState ^= randomState >>> 17;
    randomState ^= randomState << 5;
    return randomState & 0xff;
  };
  try {
    Object.defineProperty(globalThis.crypto, "getRandomValues", {
      configurable: true,
      value(array) {
        const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
        for (let index = 0; index < bytes.length; index++) bytes[index] = randomByte();
        return array;
      },
    });
  } catch {}
  try {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      configurable: true,
      value() {
        const bytes = new Uint8Array(16);
        globalThis.crypto.getRandomValues(bytes);
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0"));
        return [hex.slice(0, 4).join(""), hex.slice(4, 6).join(""), hex.slice(6, 8).join(""), hex.slice(8, 10).join(""), hex.slice(10).join("")].join("-");
      },
    });
  } catch {}
  try {
    localStorage.setItem("yore.saver.disabled", "1");
    localStorage.setItem("yore.welcome.disabled", "1");
    localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  } catch {}
})();`;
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
    desktopBuzz: measure(selectors.desktopBuzz),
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

function parseJsonOutput(raw) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return raw;
  }
  for (let i = 0; i < 4; i++) {
    if (!value || typeof value !== "object") break;
    if (Object.hasOwn(value, "data")) value = value.data;
    else if (Object.hasOwn(value, "result")) value = value.result;
    else break;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {}
  }
  return value;
}

function makeRunner(cli, session, errors) {
  const run = (args, { optional = false } = {}) => {
    const result = spawnSync(cli, ["--session", session, ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      timeout: COMMAND_TIMEOUT_MS,
    });
    if (result.status === 0) return result.stdout.trim();
    const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim();
    if (optional) {
      errors.push({ command: args.join(" "), detail });
      return null;
    }
    throw new Error(`agent-browser ${args.join(" ")} failed: ${detail}`);
  };
  const evaluate = (expression, options) => {
    const raw = run(["--json", "eval", expression], options);
    return raw == null ? null : parseJsonOutput(raw);
  };
  return { run, evaluate };
}

function sleep(milliseconds) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const root = gitRoot();
  const cli = cliPath(root);
  const out = resolve(args.out);
  mkdirSync(out, { recursive: true });
  const errors = [];
  const runner = makeRunner(cli, args.session, errors);
  const tempRoot = mkdtempSync(join(tmpdir(), "pc-agent-browser-"));
  const initPath = join(tempRoot, "init.js");
  writeFileSync(initPath, initScript());
  const manifest = {
    schemaVersion: 1,
    viewport: { width: WIDTH, height: HEIGHT },
    scenes: {},
    errors,
  };
  const url = targetUrl(args.url, args.user || DEFAULT_USER);
  const requestedApps = appIds(args.apps);
  const scenes = args.scenes || "all";
  if (scenes !== "all" && scenes !== "apps") usage(`Unknown scene set: ${scenes}`);
  if (scenes === "apps" && requestedApps.length === 0) {
    usage("--scenes apps requires --apps");
  }
  const appWindowMarker = "[data-pc-visual-app-window]";

  const capture = async (name, target, action, optional = false, targetSurfaceSelector = null) => {
    const sceneErrors = [];
    try {
      if (action) await action();
      await sleep(120);
      const fullPath = join(out, `${name}__desktop.png`);
      runner.run(["screenshot", fullPath], { optional });
      let targetCaptured = false;
      if (target) {
        const present = runner.evaluate(
          `Boolean(document.querySelector(${JSON.stringify(target)}))`,
          { optional: true },
        );
        if (present) {
          runner.run(["screenshot", target, join(out, `${name}.png`)], { optional });
          targetCaptured = true;
        } else {
          sceneErrors.push(`target not present: ${target}`);
        }
      }
      const scene = runner.evaluate(
        `(${collectorScript()})(${JSON.stringify(name)}, ${JSON.stringify(targetSurfaceSelector)})`,
        { optional },
      );
      if (scene) {
        scene.screenshot = targetCaptured ? `${name}.png` : null;
        scene.desktopScreenshot = `${name}__desktop.png`;
        scene.errors = sceneErrors;
        manifest.scenes[name] = scene;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sceneErrors.push(message);
      manifest.scenes[name] = { scene: name, errors: sceneErrors };
      if (!optional) throw error;
    }
  };

  const waitFor = (expression, optional = false) =>
    runner.run(["wait", "--fn", expression], { optional });
  const waitForReady = () =>
    waitFor(
      `Boolean(document.querySelector(${JSON.stringify(SELECTORS.taskbar)})) && Boolean(document.querySelector(${JSON.stringify(SELECTORS.clock)})) && (!document.fonts || document.fonts.status === "loaded")`,
    );
  const click = (selector) => runner.run(["click", selector]);
  // The app marker is placed on the outer window element. Some apps open a
  // nested modal during launch (for example, Omnia's setup dialog), so the
  // marker's center can be covered by the modal body even though the app
  // itself is healthy and visible. Use the browser hit-test at that point for
  // focus in that case; the visibility/crash checks above still decide
  // whether opening the app succeeded.
  const focusMarkedAppWindow = () => {
    const point = evalPage(`(()=>{
      const marker=document.querySelector(${JSON.stringify(appWindowMarker)});
      if(!marker)return null;
      const rect=marker.getBoundingClientRect();
      if(rect.width<=0||rect.height<=0)return null;
      const x=Math.round(rect.left+rect.width/2);
      const y=Math.round(rect.top+rect.height/2);
      return {x,y,covered:document.elementFromPoint(x,y)!==marker};
    })()`);
    if (!point) throw new Error("visible app window marker has no hit-test point");
    if (!point.covered) {
      click(appWindowMarker);
      return;
    }
    runner.run(["mouse", "move", String(point.x), String(point.y)]);
    runner.run(["mouse", "down"]);
    runner.run(["mouse", "up"]);
  };
  const hoverOne = (selector) => {
    const point = evalPage(
      `(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(!el)return null;const r=el.getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}})()`,
    );
    if (!point) throw new Error(`hover target not found: ${selector}`);
    runner.run(["mouse", "move", String(Math.round(point.x)), String(Math.round(point.y))]);
  };
  const movePointerAway = () => runner.run(["mouse", "move", String(WIDTH / 2), "40"]);
  const evalPage = (expression) => runner.evaluate(expression);
  const closeMenus = () => {
    runner.run(["press", "Escape"], { optional: true });
    runner.run(["press", "Escape"], { optional: true });
    runner.evaluate(
      `(async()=>{try{const m=await import("/js/taskbar/start-menu.ts");m.closeStartMenu();}catch{}})()`,
      { optional: true },
    );
  };
  const closeQuickLook = () => {
    evalPage(
      `(async()=>{try{const m=await import("/js/quick-look.ts");m.closeQuickLook();return true}catch{return false}})()`,
      { optional: true },
    );
    waitFor(`!Boolean(document.querySelector(${JSON.stringify(SELECTORS.quickLook)}))`, true);
  };
  const openApp = (id, appArgs = []) =>
    evalPage(
      `(async()=>{const m=await import("/js/app-registry.ts");await m.openApp(${JSON.stringify(id)},...${JSON.stringify(appArgs)});return true})()`,
    );
  const killApp = (id) =>
    evalPage(
      `(async()=>{const m=await import("/js/app-registry.ts");await m.killApp(${JSON.stringify(id)});return true})()`,
    );
  const visibleAppWindowExpression = (id, mark = false) =>
    `(()=>{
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
    runner.run(["wait", "500"]);
    evalPage(
      `(async()=>{const identity=await import("/js/net-fs/identity.ts");await identity.setHostname("VISUAL-PC");return true})()`,
    );
  };
  const openRichContextMenu = () =>
    evalPage(`(async()=>{
      const [{ openContextMenu }, toolkit] = await Promise.all([
        import("/sdk/gui/menu.ts"),
        import("/sdk/gui/toolkit.ts"),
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
      ]);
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

  try {
    runner.run(["--args", GPU_ARGS, "--init-script", initPath, "open", "about:blank"]);
    runner.run(["set", "viewport", String(WIDTH), String(HEIGHT)]);
    runner.run(["open", url]);
    preparePage();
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
      await capture("taskbar-window-hover", SELECTORS.taskbar, () =>
        hoverOne(SELECTORS.taskButtons),
      );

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
        },
        true,
      );
      await capture("butler-desktop", null, null, true);
      killApp("butler");

      await capture(
        "sys-quick-look",
        SELECTORS.quickLook,
        () => {
          evalPage(`(async()=>{
            const v=await import("/js/vfs/index.ts");
            const q=await import("/js/quick-look.ts");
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
            const v=await import("/js/vfs/index.ts");
            const q=await import("/js/quick-look.ts");
            const path="/Home/Documents/Visual Baseline.svg";
            await v.write(path,{type:"image",creator:"paint",body:"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#d9e7ff"/><circle cx="60" cy="60" r="36" fill="#335d9b"/><path d="M120 30h90v60h-90z" fill="#f4c95d"/></svg>')});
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
          `(async()=>{const m=await import("/js/app-registry.ts");await m.killApp("beacon");return true})()`,
          { optional: true },
        );
      }
    }

    for (const [appIndex, appId] of requestedApps.entries()) {
      if (appIndex > 0) {
        runner.run(["open", url]);
        preparePage();
      }
      const sceneName = `app-${appId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
      let appOpened = false;
      try {
        await capture(
          sceneName,
          appWindowMarker,
          () => {
            openApp(appId, APP_LAUNCH_ARGS[appId] || []);
            appOpened = true;
            waitFor(visibleAppWindowExpression(appId));
            if (!evalPage(visibleAppWindowExpression(appId, true))) {
              throw new Error(`visible top-level window not found for app ${appId}`);
            }
            const crash = evalPage(
              `(()=>{const bsod=document.querySelector("#bsod");if(!bsod)return null;const style=getComputedStyle(bsod);return style.display!=="none"&&style.visibility!=="hidden"?bsod.innerText:null})()`,
            );
            if (crash) throw new Error(`desktop crash while opening ${appId}: ${crash}`);
            focusMarkedAppWindow();
            runner.run(["wait", "50"]);
          },
          true,
          appWindowMarker,
        );
        if (manifest.scenes[sceneName]) manifest.scenes[sceneName].appId = appId;
      } finally {
        if (appOpened) {
          runner.evaluate(
            `(async()=>{const m=await import("/js/app-registry.ts");await m.killApp(${JSON.stringify(appId)});return true})()`,
            { optional: true },
          );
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
