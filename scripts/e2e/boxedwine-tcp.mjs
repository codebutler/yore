// boxedwine-tcp.mjs — BoxedWine guest TCP → shell-server via hostConnect.
// Launches packaged PuTTY with `-telnet 10.0.2.1` (gateway) after enabling
// the Yore Shell server. Exit 0 when a telnet session appears.
//
// Usage: node scripts/e2e/boxedwine-tcp.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const HOST = process.env.SHELL_HOST || "10.0.2.1";
const OUT = "/tmp/boxedwine-tcp";
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("console", (m) => {
  const t = m.text();
  if (/boxedwine|bw-vnet|shell-server|hostConnect|WSA|sock_|pc-vnet|FATAL|fatal/i.test(t))
    console.log("[c]", t.slice(0, 260));
});
page.on("pageerror", (e) => console.log("[pe]", e.message.slice(0, 200)));

await page.goto(`${BASE}/?user=BoxedTcp&mocknet=1`, {
  waitUntil: "domcontentloaded",
  timeout: 120000,
});
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 });
await page.evaluate(() => {
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.wine.engine", "boxed");
  localStorage.setItem("yore.shellServer.serving", "1");
  localStorage.setItem("yore.vnet.wan", JSON.stringify({ enabled: false }));
});
await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 });
await page.waitForSelector("#yore-taskbar", { timeout: 60000 });
await page.waitForTimeout(1000);

async function dismissChrome() {
  await page.evaluate(() => {
    for (const w of document.querySelectorAll(".yore-window")) {
      const app = w.getAttribute("app") || "";
      const label = w.querySelector(".yore-title-label")?.textContent || "";
      if (app === "stickies" || /tip of the day/i.test(label)) {
        w.querySelector(".yore-close, .yore-close")?.click();
      }
    }
    for (const b of document.querySelectorAll("dialog.yore-dialog button")) {
      if (/cancel|close|ok|end/i.test(b.textContent || "")) b.click();
    }
  });
}
await dismissChrome();

const prep = await page.evaluate(async () => {
  const { setServingEnabled, getStatus } = await import("/sdk/system/shell-server.ts");
  const vnet = await import("/sdk/system/vnet.ts");
  const sockets = await import("/sdk/net/socket.ts");
  setServingEnabled(true);
  if (!vnet.isEnabled()) await vnet.enable({ persist: false });
  await new Promise((r) => setTimeout(r, 300));
  const sock = await sockets.hostConnect("10.0.2.1", 23);
  const bytes = await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no greeting")), 4000);
    sock.onData = (b) => {
      clearTimeout(t);
      resolve([...b].slice(0, 16));
    };
    sock.onClose = () => {
      clearTimeout(t);
      reject(new Error("closed"));
    };
  });
  sock.close();
  return { serving: getStatus().serving, bytes, isolated: !!globalThis.crossOriginIsolated };
});
console.log("prep", prep);
if (!prep.isolated) {
  console.error("FAIL: page is not crossOriginIsolated — SharedArrayBuffer unavailable");
  process.exit(3);
}

console.log("Launch BoxedWine PuTTY -telnet", HOST);
await page.evaluate(async (host) => {
  const vfs = await import("/sdk/system/files.ts");
  for (const d of [
    "/Home/Library",
    "/Home/Library/Wine",
    "/Home/Library/Wine/Programs",
    "/Home/Library/Wine/Programs/putty",
  ]) {
    try {
      await vfs.mkdir(d);
    } catch {
      /* exists */
    }
  }
  await vfs.write("/Home/Library/Wine/Programs/putty/.boxed", {
    type: "file",
    blob: new Blob([new Uint8Array([0])]),
    mime: "application/octet-stream",
    size: 1,
    origName: ".boxed",
  });
  const reg = await import("/sdk/system/apps.ts");
  const wine = await reg.loadAppModule("wine");
  await wine.openExe("/Home/Library/Wine/Programs/putty/.boxed", {
    demoId: "putty",
    args: `-telnet ${host}`,
  });
}, HOST);

let sawSession = false;
let last = null;
for (let i = 0; i < 60; i++) {
  await page.waitForTimeout(1000);
  if (i === 2 || i === 10) await dismissChrome();
  last = await page.evaluate(async () => {
    for (const b of document.querySelectorAll("dialog.yore-dialog button")) {
      if (/wait|end|ok|close|cancel/i.test(b.textContent || "")) b.click();
    }
    const wins = [...document.querySelectorAll('.yore-window[app="wine"]')].map((w) => ({
      label: w.querySelector(".yore-title-label")?.textContent || w.getAttribute("name") || "",
      w: w.offsetWidth,
      h: w.offsetHeight,
    }));
    const { getStatus } = await import("/sdk/system/shell-server.ts");
    return { wins, sessions: getStatus().sessions.length };
  });
  console.log(
    `t=${i + 1}s`,
    JSON.stringify(last.wins.map((w) => w.label)),
    "sessions",
    last.sessions,
  );
  if (last.sessions > 0) {
    sawSession = true;
    await page.waitForTimeout(2500);
    await dismissChrome();
    break;
  }
  if (i === 15 || i === 35) {
    await page.screenshot({ path: path.join(OUT, `t${i}.png`) });
  }
}

await dismissChrome();
await page.screenshot({ path: path.join(OUT, "boxedwine-tcp.png") });
console.log("RESULT", {
  sawSession,
  sessions: last?.sessions,
  shot: path.join(OUT, "boxedwine-tcp.png"),
});
await browser.close();
process.exit(sawSession ? 0 : 2);
