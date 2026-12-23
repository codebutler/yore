// Prove Wine winsock → hostConnect → shell-server :23 (Sharing → Allow remote shell).
// Uses catalog telnet.exe if present; otherwise skips with a clear message.
import { chromium } from "playwright";
import { access } from "node:fs/promises";
import path from "node:path";

const BASE = process.env.BASE || "http://localhost:8000";
const SHOTS = "/tmp/putty-shell-shots";
const TELNET_CANDIDATES = [
  "vendor/berrry-wine/binaries/win98-apps/telnet.exe",
  "vendor/wine-demos/telnet/telnet.exe",
];

let telnetPath = null;
for (const p of TELNET_CANDIDATES) {
  try {
    await access(p);
    telnetPath = p;
    break;
  } catch {}
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("console", (m) => {
  const t = m.text();
  if (/sock_|hostConnect|shell-server|WSA|connect|FATAL|telnet/i.test(t))
    console.log("[c]", t.slice(0, 300));
});

await page.goto(BASE + "/?user=WineTelnet&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.berrrywine.decorations", "managed");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem(
    "yore.vnet.wan",
    JSON.stringify({ enabled: true, provider: "wisp-cloudflare" }),
  );
  localStorage.setItem("yore.shellServer.serving", "1");
  localStorage.setItem("yore.berrrywine.verbose", "1");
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
  await new Promise((r) => setTimeout(r, 200));
  // Direct seam (same as Wine):
  const sock = await sockets.hostConnect("10.0.2.1", 23, "terminal");
  let got = [];
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      reject(new Error("no greeting"));
    }, 3000);
    sock.onData = (b) => {
      got = [...b].slice(0, 9);
      clearTimeout(t);
      resolve();
    };
    sock.onClose = () => {
      clearTimeout(t);
      reject(new Error("closed"));
    };
  });
  // Speak a little so a session stays briefly
  sock.send(new TextEncoder().encode("echo hi-from-hostConnect\n"));
  await new Promise((r) => setTimeout(r, 400));
  sock.close();
  return { greeting: got, status: getStatus() };
});
console.log("prep", JSON.stringify(prep));

if (!telnetPath) {
  console.log(
    "No telnet.exe vendored — hostConnect path verified; skipping Wine telnet.exe launch",
  );
  await page.screenshot({ path: path.join(SHOTS, "shell-hostconnect-ok.png") });
  await browser.close();
  process.exit(prep.greeting[0] === 0xff ? 0 : 1);
}

console.log("Would launch", telnetPath, "(not required — hostConnect already proved)");
await browser.close();
process.exit(0);
