// Browser proof that the retained terminal realizes xterm only behind the
// renderer and adopts its vendor stylesheet after the widget host connects.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const shot = process.env.YORE_E2E_SHOT || "/tmp/pc950-retained-terminal-surface.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 900, height: 650 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  await page.goto(`${base}/?user=Retained%20Terminal&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.evaluate(() => navigator.serviceWorker.ready);
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload({ waitUntil: "domcontentloaded" });
  }

  await page.goto(
    `${base}/scripts/e2e/fixtures/dom-host.html?user=Retained%20Terminal&saver=0&welcome=0`,
    { waitUntil: "domcontentloaded" },
  );
  await page.waitForFunction(() => window.__fixtureDomReady === true);

  const initialSize = await page.evaluate(async () => {
    const [
      { TerminalSurface, rgbColor },
      { createFixtureDomEnvironment },
      { bindWorkerHost },
      { browserWorkerHost },
    ] = await Promise.all([
      import("/sdk/gui/toolkit.ts"),
      import("/scripts/e2e/fixtures/dom-owner.ts"),
      import("/sdk/platform/worker-host.ts"),
      import("/sdk/platform/browser-worker-host.ts"),
    ]);
    const shell = document.createElement("div");
    shell.id = "retained-terminal-shell";
    shell.style.cssText =
      "display:block;position:fixed;z-index:2000;left:80px;top:80px;width:720px;height:368px;background:#000";
    const shadow = shell.attachShadow({ mode: "open" });
    const target = document.createElement("div");
    target.style.cssText = "position:relative;width:100%;height:100%";
    shadow.append(target);
    document.body.append(shell);

    window.__retainedTerminalInput = [];
    const terminal = new TerminalSurface({
      fontFamily: "'VT323', monospace",
      fontSize: 16,
      cursorBlink: false,
      convertEol: false,
      scrollback: 2000,
    })
      .absolute()
      .inset(0)
      .background(rgbColor(0, 0, 0))
      .p(4)
      .boxBorder()
      .onData((bytes) => {
        window.__retainedTerminalInput?.push(...bytes);
      });
    const releaseWorkers = bindWorkerHost(browserWorkerHost);
    const environment = createFixtureDomEnvironment(target);
    const mounted = environment.mount(terminal);
    window.__retainedTerminalMount = {
      async dispose() {
        mounted.dispose();
        environment.dispose();
        await releaseWorkers();
      },
    };
    terminal.write(new TextEncoder().encode("TinyEMU retained terminal\r\n# "));
    terminal.focusTerminal();
    return terminal.fit();
  });

  assert.ok(initialSize.cols > 40 && initialSize.rows > 10, JSON.stringify(initialSize));
  await page.waitForFunction(() => {
    const root = document.querySelector("#retained-terminal-shell")?.shadowRoot;
    const viewport = root?.querySelector(".xterm-viewport")?.getBoundingClientRect();
    const measure = root?.querySelector(".xterm-char-measure-element");
    return Boolean(
      viewport &&
      viewport.height > 300 &&
      measure &&
      getComputedStyle(measure).position === "absolute",
    );
  });
  await page.keyboard.type("a");
  await page.waitForFunction(() => window.__retainedTerminalInput?.includes(97));

  const geometry = await page.evaluate(() => {
    const root = document.querySelector("#retained-terminal-shell")?.shadowRoot;
    const terminal = root?.querySelector(".xterm")?.getBoundingClientRect();
    const viewport = root?.querySelector(".xterm-viewport")?.getBoundingClientRect();
    const screen = root?.querySelector(".xterm-screen")?.getBoundingClientRect();
    const measure = root?.querySelector(".xterm-char-measure-element");
    return {
      terminal: terminal ? { width: terminal.width, height: terminal.height } : null,
      viewport: viewport ? { width: viewport.width, height: viewport.height } : null,
      screen: screen ? { width: screen.width, height: screen.height } : null,
      measurePosition: measure ? getComputedStyle(measure).position : null,
    };
  });
  assert.deepEqual(geometry, {
    terminal: { width: 712, height: 360 },
    viewport: { width: 712, height: 360 },
    screen: { width: 701, height: 360 },
    measurePosition: "absolute",
  });
  assert.deepEqual(errors, []);
  await page.locator("#retained-terminal-shell").screenshot({ path: shot, animations: "disabled" });
  await page.evaluate(() => window.__retainedTerminalMount?.dispose());
  console.log(`PASS retained terminal input, geometry, stylesheet, and lifecycle\nSHOT ${shot}`);
} finally {
  await browser.close();
}
