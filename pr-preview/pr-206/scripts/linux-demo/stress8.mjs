// stress8.mjs — #118 repro driver: boot stress8.html (one kernel, 8 hvc
// consoles), run a tight fork loop on all 8 at once, report PANIC or SURVIVED.
// Run: PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers bun stress8.mjs [iters]
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const port = Number(process.env.PORT || 8137);
const N = 8;
const ITERS = Number(process.argv[2] || 120);

const server = spawn("python3", ["dev-server.py", String(port)], { cwd: root, stdio: "ignore" });
const stop = () => { try { server.kill(); } catch {} };
process.on("exit", stop);
await new Promise((r) => setTimeout(r, 800));

const launch = {
  headless: process.env.HEADED ? false : true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
};
if (process.env.CHROME_BIN) launch.executablePath = process.env.CHROME_BIN;
const browser = await chromium.launch(launch);
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
page.on("crash", () => console.log("[crash] page target crashed"));
page.on("console", (m) => { if (process.env.VERBOSE) console.log("[console]", m.text()); });

await page.goto(`http://localhost:${port}/scripts/linux-demo/stress8.html`, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => window.__ready || window.__err, null, { timeout: 45000 }).catch(() => {});
const initErr = await page.evaluate(() => window.__err);
if (initErr) { console.log("FAIL init:", initErr); await browser.close(); process.exit(2); }

const cons = (i) => page.evaluate((n) => window.__c[n] || "", i);
const all = () => Promise.all(Array.from({ length: N }, (_, i) => cons(i)));
const promptRe = /[#$] $/;

let booted = false;
const bootDeadline = Date.now() + 90000;
while (Date.now() < bootDeadline) {
  await new Promise((r) => setTimeout(r, 1000));
  const cs = await all();
  if (cs.every((c) => promptRe.test(c.trimEnd() + " ") || /[#$]\s*$/.test(c.trimEnd()))) { booted = true; break; }
}
if (!booted) {
  const cs = await all();
  console.log("FAIL boot — consoles:\n" + cs.map((c, i) => `--c${i}--\n${c.slice(-300)}`).join("\n"));
  await browser.close(); process.exit(2);
}
console.log(`[stress8] all ${N} consoles at prompt — firing ${ITERS}-iter fork loops on all ${N}`);

for (let i = 0; i < N; i++) {
  await page.evaluate(({ i, cmd }) => window["__send" + i](cmd), {
    i,
    cmd: `i=0; while [ $i -lt ${ITERS} ]; do ls / >/dev/null 2>&1; i=$((i+1)); done; echo DONE_${i}\n`,
  });
}

const doneRe = (i) => new RegExp(`^DONE_${i}\\s*$`, "m");
const panicRe = /Kernel panic|Aiee|make_task_dead|Oops/i;
let verdict = null, detail = "";
const deadline = Date.now() + 300000;
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1500));
  const cs = await all();
  const joined = cs.join("\n");
  if (panicRe.test(joined)) {
    verdict = "PANIC";
    const m = joined.match(/.{0,400}(Kernel panic|Aiee)[^]{0,1200}/);
    detail = m ? m[0] : "";
    break;
  }
  if (cs.every((c, i) => doneRe(i).test(c))) { verdict = "SURVIVED"; break; }
}
if (!verdict) {
  verdict = "TIMEOUT";
  const cs = await all();
  detail = cs.map((c, i) => `--c${i} tail--\n${c.slice(-200)}`).join("\n");
}
await browser.close();
stop();
console.log(`[stress8] ${verdict}`);
if (detail) console.log(detail);
process.exit(verdict === "SURVIVED" ? 0 : 1);
