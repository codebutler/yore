// Verify PuTTY (Wine) can telnet to local shell-server when Sharing → Allow remote shell is on.
import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.BASE || "http://localhost:8000";
const EXE = process.env.PUTTY_EXE || "/workspace/vendor/wine-demos/putty/putty.exe";
const HOST = process.env.SHELL_HOST || "10.0.2.1";
const SHOTS = process.env.SHOTS || "/tmp/putty-shell-shots";
await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => console.log("[pageerror]", e.message));
page.on("console", (m) => {
  const t = m.text();
  if (/wine|putty|shell-server|WSA|sock_|telnet|hostConnect|accept|fatal|crash|session/i.test(t)) {
    console.log("[console]", t.slice(0, 400));
  }
});

await page.goto(BASE + "/?user=PuttyShell&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
  timeout: 60000,
});
await page.evaluate(() => {
  localStorage.setItem("cb.wine.decorations", "managed");
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.tips.disabled", "1");
  localStorage.setItem("cb.tips.showOnStartup", "0");
  localStorage.setItem("cb.vnet.wan", JSON.stringify({ enabled: true, provider: "wisp-cloudflare" }));
  localStorage.setItem("cb.shellServer.serving", "1");
});
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, {
  timeout: 60000,
});
await page.waitForTimeout(2500);

await page.evaluate(() => {
  for (const w of document.querySelectorAll(".tk-window")) {
    const app = w.getAttribute("app") || "";
    const label = w.querySelector(".cb-title-label")?.textContent || "";
    if (app === "stickies" || /tip of the day/i.test(label)) {
      w.querySelector("cb-close, .cb-close")?.click();
    }
  }
});

const prep = await page.evaluate(async () => {
  const { setServingEnabled, getServingEnabledSync, getStatus } = await import(
    "/js/shell-server/index.ts"
  );
  const { saveWanPrefs, loadWanPrefs } = await import("/js/vnet/wan/config.ts");
  const vnet = await import("/js/vnet/index.ts");
  saveWanPrefs({ enabled: true, provider: "wisp-cloudflare" });
  setServingEnabled(true);
  if (!vnet.isEnabled()) await vnet.enable();
  await new Promise((r) => setTimeout(r, 400));
  // Sanity: hostConnect greets before we bother Wine.
  let probe = null;
  try {
    const sock = await vnet.hostConnect("10.0.2.1", 23);
    const bytes = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no greeting")), 3000);
      sock.onData = (b) => {
        clearTimeout(t);
        resolve([...b].slice(0, 9));
      };
      sock.onClose = () => {
        clearTimeout(t);
        reject(new Error("closed"));
      };
    });
    sock.close();
    probe = { ok: true, bytes };
  } catch (e) {
    probe = { ok: false, err: String(e.message || e) };
  }
  return {
    serving: getServingEnabledSync(),
    status: getStatus(),
    wan: loadWanPrefs(),
    vnetEnabled: vnet.isEnabled(),
    probe,
  };
});
console.log("prep", JSON.stringify(prep, null, 2));
if (!prep.probe?.ok) {
  await page.screenshot({ path: path.join(SHOTS, "putty-shell-fail-probe.png") });
  await browser.close();
  process.exit(1);
}

const exeBytes = await readFile(EXE);
const b64 = exeBytes.toString("base64");
const exeName = path.basename(EXE).toLowerCase();
console.log("Injecting", exeName, exeBytes.length, "→ telnet", HOST);

await page.evaluate(
  async ({ b64, name }) => {
    const vfs = await import("/js/vfs/index.ts");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    for (const d of ["/Home/Programs", "/Home/Programs/PuTTY"]) {
      try {
        await vfs.mkdir(d);
      } catch {}
    }
    await vfs.write("/Home/Programs/PuTTY/" + name, {
      type: "file",
      blob: new Blob([bytes]),
      mime: "application/octet-stream",
      size: bytes.length,
      origName: name,
    });
  },
  { b64, name: exeName },
);

const args = `-telnet ${HOST}`;
console.log("Launching PuTTY with args:", args);
const launchResult = await page.evaluate(
  async ({ name, args }) => {
    const reg = await import("/js/app-registry.ts");
    const wine = await reg.loadAppModule("wine");
    try {
      await wine.openExe("/Home/Programs/PuTTY/" + name, { args });
      return { ok: true };
    } catch (e) {
      return { ok: false, err: String(e?.stack || e) };
    }
  },
  { name: exeName, args },
);
console.log("launchResult", launchResult);

let sawSession = false;
let lastStatus = null;
let lastWins = [];
for (let i = 0; i < 50; i++) {
  await page.waitForTimeout(1000);
  const state = await page.evaluate(async () => {
    for (const b of document.querySelectorAll("dialog.cb-dialog button, .cb-dialog button")) {
      if (/wait|end|ok|close/i.test(b.textContent || "")) b.click();
    }
    for (const w of document.querySelectorAll(".tk-window")) {
      const app = w.getAttribute("app") || "";
      const label = w.querySelector(".cb-title-label")?.textContent || "";
      if (app === "stickies" || /tip of the day/i.test(label)) {
        w.querySelector("cb-close, .cb-close")?.click();
      }
    }
    const wins = [...document.querySelectorAll('.tk-window[app="wine"]')].map((w) => ({
      title: w.getAttribute("name") || "",
      label: w.querySelector(".cb-title-label")?.textContent || "",
      w: w.offsetWidth,
      h: w.offsetHeight,
    }));
    const { getStatus } = await import("/js/shell-server/index.ts");
    return { wins, status: getStatus() };
  });
  lastStatus = state.status;
  lastWins = state.wins;
  const sessions = lastStatus?.sessions?.length || 0;
  console.log(
    `t=${i + 1}s wins=${state.wins.length} sessions=${sessions}`,
    JSON.stringify(state.wins.map((w) => w.label || w.title)),
  );
  if (sessions > 0) {
    sawSession = true;
    await page.waitForTimeout(2000);
    break;
  }
}

await page.screenshot({ path: path.join(SHOTS, "putty-shell.png"), fullPage: false });
console.log("Screenshot →", path.join(SHOTS, "putty-shell.png"));
console.log(
  "RESULT",
  JSON.stringify({ sawSession, lastWins, status: lastStatus }, null, 2),
);

await browser.close();
process.exit(sawSession ? 0 : 2);
