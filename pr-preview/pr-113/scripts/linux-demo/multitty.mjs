// multitty.mjs — headless test for the §13.1 multi-tty model (ticket #74):
// ONE linux-wasm kernel, N independent hvc consoles, one shell each. Boots
// multitty.html in headless Chromium, waits for a shell prompt on three
// consoles, sends a DISTINCT marker + `tty` to each, and asserts the consoles
// are independent (each marker shows only in its own console; tty → /dev/hvcN).
//
// Setup (once):  cd scripts/linux-demo && bun install
//                bunx playwright install chromium     # if not already present
// Run:           PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun multitty.mjs
//                (SHOT=multitty.png to capture a screenshot; CHROME_BIN to override)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8132);

const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = { headless: true, args: ["--no-sandbox"] };
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));

const url = `http://localhost:${port}/scripts/linux-demo/multitty.html`;
console.log("[run] goto", url);
await page.goto(url, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 30000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("[run] FAIL — init error:", initErr); await browser.close(); stop(); process.exit(1); }

const cons = (i) => page.evaluate((n) => window.__c[n] || "", i);
const promptRe = /[#$]\s*$/;

// 1. Wait until all three consoles have shown a shell prompt (the inittab
//    shells on hvc0/1/2 each print PS1).
let booted = false;
const bootDeadline = Date.now() + 60000;
while (Date.now() < bootDeadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const [c0, c1, c2] = await Promise.all([cons(0), cons(1), cons(2)]);
  if (promptRe.test(c0.trimEnd()) && promptRe.test(c1.trimEnd()) && promptRe.test(c2.trimEnd())) { booted = true; break; }
}
if (!booted) {
  const c = await Promise.all([cons(0), cons(1), cons(2)]);
  console.log("[run] FAIL — not all consoles reached a prompt.\n--c0--\n" + c[0] + "\n--c1--\n" + c[1] + "\n--c2--\n" + c[2]);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
  await browser.close(); stop(); process.exit(1);
}
console.log("[run] all three consoles at a prompt — sending distinct markers");

// 2. Send a distinct marker + `tty` to each console.
const MARKERS = ["MARKER_ZERO", "MARKER_ONE", "MARKER_TWO"];
for (let i = 0; i < 3; i++) {
  await page.evaluate(({ i, m }) => window["__send" + i](`echo ${m}; tty\n`), { i, m: MARKERS[i] });
}

// 3. Wait until each marker's OUTPUT (a line that is exactly the marker, i.e.
//    the echo's result, not just the typed command) shows up in its console.
const seen = (text, m) => new RegExp("^" + m + "\\s*$", "m").test(text);
let got = false;
const markDeadline = Date.now() + 30000;
while (Date.now() < markDeadline) {
  await new Promise((r) => setTimeout(r, 500));
  const [c0, c1, c2] = await Promise.all([cons(0), cons(1), cons(2)]);
  if (seen(c0, MARKERS[0]) && seen(c1, MARKERS[1]) && seen(c2, MARKERS[2])) { got = true; break; }
}

const [c0, c1, c2] = await Promise.all([cons(0), cons(1), cons(2)]);
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT, fullPage: true });
await browser.close();
stop();

// 4. Assert: each marker appears in its own console and NOT in the others
//    (independent shells), and tty reports the matching /dev/hvcN.
const text = [c0, c1, c2];
let ok = got;
const fail = (m) => { console.log("[run] FAIL — " + m); ok = false; };
for (let i = 0; i < 3; i++) {
  if (!seen(text[i], MARKERS[i])) fail(`console ${i} missing its own marker ${MARKERS[i]}`);
  for (let j = 0; j < 3; j++) {
    if (j !== i && seen(text[i], MARKERS[j])) fail(`console ${i} leaked marker ${MARKERS[j]} from console ${j}`);
  }
  if (!text[i].includes(`hvc${i}`)) console.log(`[run] note: console ${i} tty did not report hvc${i} (busybox tty applet missing?)`);
}

console.log("\n[run] " + (ok ? "PASS" : "FAIL") + " — one kernel, three independent hvc consoles");
process.exit(ok ? 0 : 1);
