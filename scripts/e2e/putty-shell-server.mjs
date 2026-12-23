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
page.on("console", (m) => {
  const t = m.text();
  if (/FATAL|UNIMPLEMENTED|sock_|shell-server|WSA|connect|socket/i.test(t))
    console.log("[c]", t.slice(0, 300));
});

await page.goto(BASE + "/?user=PuttyShell&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.berrrywine.decorations", "managed");
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.tips.disabled", "1");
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

const prep = await page.evaluate(async () => {
  const { setServingEnabled, getStatus } = await import("/sdk/system/shell-server.ts");
  const { saveWanPrefs } = await import("/sdk/system/vnet/wan/config.ts");
  const vnet = await import("/sdk/system/vnet.ts");
  const sockets = {
    // The stack itself: these probes test it, below the program-facing Socket.
    ...(await import("/sdk/system/vnet.ts")),
    ...(await import("/sdk/system/vnet/internal/services.ts")),
  };
  saveWanPrefs({ enabled: true, provider: "wisp-cloudflare" });
  setServingEnabled(true);
  if (!vnet.isEnabled()) await vnet.enable();
  await new Promise((r) => setTimeout(r, 300));
  const sock = await sockets.hostConnect("10.0.2.1", 23, "terminal");
  const bytes = await new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new Error("no greeting"));
    }, 3000);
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
  return { status: getStatus(), bytes };
});
console.log(
  "hostConnect telnet greeting",
  prep.bytes,
  "sessions after probe",
  prep.status.sessions.length,
);

const exeBytes = await readFile(EXE);
const b64 = exeBytes.toString("base64");
await page.evaluate(
  async ({ b64 }) => {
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
  },
  { b64 },
);

console.log("Launch PuTTY -telnet", HOST);
await page.evaluate(async (host) => {
  const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
  const wine = await loadWineApp();
  await wine.openExe("/Home/Programs/PuTTY/putty.exe", { args: `-telnet ${host}` });
}, HOST);

let sawSession = false;
for (let i = 0; i < 25; i++) {
  await page.waitForTimeout(1000);
  const state = await page.evaluate(async () => {
    for (const b of document.querySelectorAll("dialog.yore-dialog button")) {
      if (!(b instanceof HTMLElement)) throw new Error("Dialog action is not an HTML element");
      if (/wait|end|ok|close/i.test(b.textContent || "")) b.click();
    }
    const wins = [...document.querySelectorAll('.yore-window[app="berrrywine"]')].map((w) => {
      if (!(w instanceof HTMLElement)) throw new Error("Wine window is not an HTML element");
      return {
        label: w.querySelector(".yore-title-label")?.textContent || "",
        w: w.offsetWidth,
        h: w.offsetHeight,
      };
    });
    const { getStatus } = await import("/sdk/system/shell-server.ts");
    return { wins, sessions: getStatus().sessions };
  });
  console.log(
    `t=${String(i + 1)}s`,
    JSON.stringify(state.wins.map((w) => w.label)),
    "sessions",
    state.sessions.length,
  );
  if (state.sessions.length > 0) {
    sawSession = true;
    await page.waitForTimeout(1500);
    break;
  }
  if (state.wins.some((w) => w.w > 200) && i === 6) {
    await page.screenshot({ path: path.join(SHOTS, "putty-telnet-window.png") });
  }
}
await page.screenshot({ path: path.join(SHOTS, "putty-shell.png") });
console.log("RESULT", { sawSession, shot: path.join(SHOTS, "putty-shell.png") });
await browser.close();
process.exit(sawSession ? 0 : 2);
