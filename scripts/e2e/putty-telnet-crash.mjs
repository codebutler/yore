import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { startAndAnswer } from "./lib/emulated.mjs";

const SHOTS = "/tmp/putty-shell-shots";
await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
/** @type {string[]} */
const logs = [];
page.on("console", (m) => {
  const t = m.text();
  logs.push(t);
  if (/FATAL|UNIMPLEMENTED|unimplemented|Missing|crash|WSA|sock_|connect|putty|wine|API/i.test(t)) {
    console.log("[c]", t.slice(0, 500));
  }
});
page.on("pageerror", (e) => {
  console.log("[pe]", e.message);
});

await page.goto("http://localhost:8000/?user=PuttyCrash&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.berrrywine.decorations", "managed");
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.berrrywine.verbose", "1");
  localStorage.setItem(
    "yore.vnet.wan",
    JSON.stringify({ enabled: true, provider: "wisp-cloudflare" }),
  );
  localStorage.setItem("yore.shellServer.serving", "1");
});
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.waitForTimeout(2000);

await page.evaluate(async () => {
  const { setServingEnabled } = await import("/sdk/system/shell-server.ts");
  const { saveWanPrefs } = await import("/sdk/system/vnet/wan/config.ts");
  const vnet = await import("/sdk/system/vnet.ts");
  saveWanPrefs({ enabled: true, provider: "wisp-cloudflare" });
  setServingEnabled(true);
  if (!vnet.isEnabled()) await vnet.enable();
});

const exeBytes = await readFile("/workspace/vendor/wine-demos/putty/putty.exe");
const b64 = exeBytes.toString("base64");
await page.evaluate(async (b64) => {
  const vfs = await import("/sdk/system/files.ts");
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  for (const d of ["/Home/Programs", "/Home/Programs/PuTTY"]) {
    try {
      await vfs.mkdir(d);
    } catch {}
  }
  await vfs.write("/Home/Programs/PuTTY/putty.exe", {
    type: "file",
    blob: new Blob([bytes]),
    mime: "application/octet-stream",
    size: bytes.length,
    origName: "putty.exe",
  });
}, b64);

console.log("launch -telnet");
await startAndAnswer(page, () =>
  page.evaluate(async () => {
    const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
    const wine = await loadWineApp();
    await wine.openExe("/Home/Programs/PuTTY/putty.exe", { args: "-telnet 10.0.2.1" });
  }),
);

for (let i = 0; i < 12; i++) {
  await page.waitForTimeout(1000);
  const s = await page.evaluate(async () => {
    const wins = [...document.querySelectorAll('.yore-window[app="berrrywine"]')].map(
      (w) => w.querySelector(".yore-title-label")?.textContent,
    );
    const { getStatus } = await import("/sdk/system/shell-server.ts");
    return { wins, sessions: getStatus().sessions.length };
  });
  console.log(`t=${String(i + 1)}`, JSON.stringify(s));
  if (logs.some((l) => /FATAL|UNIMPLEMENTED API/i.test(l)) && i >= 3) break;
}

await page.screenshot({ path: path.join(SHOTS, "putty-telnet-crash.png") });
console.log("--- unimplemented ---");
for (const l of logs) {
  if (/UNIMPLEMENTED|FATAL|Missing API|ordinal/i.test(l)) console.log(l.slice(0, 400));
}
await browser.close();
