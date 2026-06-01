// Verify the Window chrome matches v1 (run: `bun scripts/visual/window-chrome-verify.mjs`).
// v1 behavior: chrome controls are empty 11×11 bordered squares; the glyph is a
// ::after that's opacity:0 at rest and opacity:1 on :hover. Titlebar is a
// pinstripe gradient; the title is an uppercase VT323 chip. Asserts the ::after
// opacity flips on hover, the pinstripe + uppercase, and screenshots rest+hover.
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const PORT = 8746;
const BASE = `http://localhost:${PORT}`;
const server = spawn("python3", ["dev-server.py", String(PORT)], { cwd: REPO, stdio: "ignore" });
async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${BASE}/index.html`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("dev server did not start");
}

const checks = [];
const check = (name, ok, detail) => { checks.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };

let exitCode = 0;
try {
  await waitForServer();
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  await page.goto(`${BASE}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(900);

  // Locate the close control + titlebar + title in the app shadow root.
  const geom = await page.evaluate(() => {
    const host = [...document.body.querySelectorAll("div")].find(
      (d) => d.shadowRoot && d.shadowRoot.textContent.includes("SES compartment"),
    );
    const root = host.shadowRoot;
    const close = root.querySelector('[data-chrome="close"]');
    const tb = root.querySelector("[data-titlebar]");
    const title = root.querySelector("[data-title-label]");
    const r = close.getBoundingClientRect();
    return {
      restOpacity: getComputedStyle(close, "::after").opacity,
      tbBg: getComputedStyle(tb).backgroundImage,
      titleTransform: getComputedStyle(title).textTransform,
      titleText: title.textContent,
      cx: r.x + r.width / 2, cy: r.y + r.height / 2,
      cw: r.width, ch: r.height,
    };
  });
  console.log("geom:", JSON.stringify(geom));
  check("control is an 11×11 square", Math.round(geom.cw) === 11 && Math.round(geom.ch) === 11, `${geom.cw}×${geom.ch}`);
  check("glyph hidden at rest (::after opacity 0)", geom.restOpacity === "0", `opacity=${geom.restOpacity}`);
  check("titlebar is a pinstripe gradient", /gradient/.test(geom.tbBg), geom.tbBg.slice(0, 40));
  check("title is uppercased", geom.titleTransform === "uppercase", geom.titleTransform);

  // Screenshot at rest.
  await page.screenshot({ path: join(REPO, "scripts", "visual", "window-chrome-rest.png") });

  // Hover the close control → glyph should reveal (::after opacity → 1).
  await page.mouse.move(geom.cx, geom.cy);
  await page.waitForTimeout(300); // clear the 0.15s opacity transition
  const hoverOpacity = await page.evaluate(() => {
    const host = [...document.body.querySelectorAll("div")].find(
      (d) => d.shadowRoot && d.shadowRoot.textContent.includes("SES compartment"),
    );
    const close = host.shadowRoot.querySelector('[data-chrome="close"]');
    return getComputedStyle(close, "::after").opacity;
  });
  check("glyph reveals on hover (::after opacity 1)", hoverOpacity === "1", `opacity=${hoverOpacity}`);
  await page.screenshot({ path: join(REPO, "scripts", "visual", "window-chrome-hover.png") });
  console.log("screenshots: window-chrome-rest.png, window-chrome-hover.png");

  await browser.close();
} catch (e) {
  console.error("verify error:", e);
  exitCode = 1;
} finally {
  server.kill();
}
if (checks.some((c) => !c)) exitCode = 1;
process.exit(exitCode);
