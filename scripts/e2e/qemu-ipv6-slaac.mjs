import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import { chromium } from "playwright";
const PORT = process.argv[2] || "8934";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.addInitScript(installBrowserInspection);
// Bust any HTTP cache on the kernel
await page.route("**/vendor/qemu/bzImage", async (route) => {
  const resp = await route.fetch();
  const body = await resp.body();
  console.log("[route] bzImage bytes", body.byteLength);
  await route.fulfill({ response: resp, body });
});
await page.goto(`http://localhost:${PORT}/?user=E2E`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
await page.waitForTimeout(1000);
await page.evaluate(async () => {
  const reg = await import("/sdk/system/apps.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      reg.killApp(id);
      await Promise.resolve();
    } catch {}
  }
  const vnet = await import("/sdk/system/vnet.ts");
  await vnet.enable({ persist: false });
});
await page.evaluate(async () => {
  const store = await import("/apps/machines/store.ts");
  await store.createVm({ name: "SLAAC", backendId: "qemu", profileId: "qemu-linux-x86_64" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
});
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("SLAAC").first().click();
await manager.getByText("Start", { exact: true }).click();
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 60_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.yore-window[app="machines"]')].find((w) =>
    window.__pcE2E?.root(w)?.querySelector("canvas"),
  );
  const mountedCanvas = window.__pcE2E?.root(vm)?.querySelector("canvas");
  if (!(vm instanceof HTMLElement) || !mountedCanvas)
    throw new Error("VM window/canvas is missing");
  window.__vmWin = vm;
  window.__vmCanvas = mountedCanvas;
});
async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    if (!c) throw new Error("VM canvas is missing");
    const context = c.getContext("2d");
    if (!context) throw new Error("VM canvas context is missing");
    const d = context.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) {
      const byte = d[i];
      if (byte === undefined) throw new Error("Missing pixel byte");
      h = (h * 31 + byte) | 0;
    }
    return h;
  });
}
let interactive = false;
for (const end = Date.now() + 240000; Date.now() < end; ) {
  await page.evaluate(() => {
    window.__vmWin?.classList.add("active");
    window.__vmCanvas?.focus();
  });
  const pre = await canvasHash();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2000);
  if (pre !== 0 && (await canvasHash()) !== pre) {
    interactive = true;
    break;
  }
}
if (!interactive) {
  console.error("E2E FAIL: not interactive");
  process.exit(1);
}
/** @type {Partial<Record<string,string>>} */
const SHIFTED = {
  "|": "Backslash",
  "!": "Digit1",
  ":": "Semicolon",
  '"': "Quote",
  ">": "Period",
  "<": "Comma",
  "?": "Slash",
  _: "Minus",
  "&": "Digit7",
  "{": "BracketLeft",
  "}": "BracketRight",
};
/** @param {string} s */
async function guestType(s) {
  for (const ch of s) {
    if (/[A-Z]/.test(ch)) await page.keyboard.press(`Shift+Key${ch}`);
    else if (SHIFTED[ch]) await page.keyboard.press(`Shift+${SHIFTED[ch]}`);
    else await page.keyboard.press(ch === " " ? "Space" : ch);
    await page.waitForTimeout(30);
  }
}
/** @param {string} cmd @param {number} [settleMs] */
async function guestRun(cmd, settleMs = 1500) {
  await page.evaluate(() => {
    window.__vmWin?.classList.add("active");
    window.__vmCanvas?.focus();
  });
  await guestType(cmd);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(settleMs);
}

// Use 9p after DHCP — same as qemu-vnet.mjs
await guestRun("udhcpc -i eth0 -n -q", 8000);
await guestRun("ls /proc/net > /mnt/yore/Home/slaac_procnet.txt", 2000);
await guestRun("ip addr > /mnt/yore/Home/slaac_ip.txt", 2000);
await guestRun("cat /proc/net/if_inet6 > /mnt/yore/Home/slaac_inet6.txt", 2000);
await guestRun("ip -6 route > /mnt/yore/Home/slaac_rt.txt", 2000);
await page.locator("canvas").last().screenshot({ path: "/tmp/qemu-slaac.png" });

const files = await page.evaluate(async () => {
  const vfs = await import("/sdk/system/files.ts");
  /** @param {string} p */
  const read = async (p) => {
    try {
      return await (await vfs.readBlob(p)).text();
    } catch (e) {
      return `ERR ${String(e)}`;
    }
  };
  return {
    procnet: await read("/Home/slaac_procnet.txt"),
    ip: await read("/Home/slaac_ip.txt"),
    inet6: await read("/Home/slaac_inet6.txt"),
    rt: await read("/Home/slaac_rt.txt"),
  };
});
console.log("=== /proc/net ===\n" + files.procnet);
console.log("=== ip addr ===\n" + files.ip);
console.log("=== if_inet6 ===\n" + files.inet6);
console.log("=== routes6 ===\n" + files.rt);
const hasV4 = /inet 10\.0\.2\.\d+/.test(files.ip);
const hasLl = /fe80:/i.test(files.ip) || /^fe80/im.test(files.inet6);
const hasUla = /fdcb:/i.test(files.ip) || /fdcb000000000002/i.test(files.inet6);
console.log({ hasV4, hasLl, hasUla });
if (!hasV4 || !hasLl || !hasUla) {
  console.error("E2E FAIL");
  process.exit(1);
}
console.log("E2E PASS: DHCPv4 + SLAAC ULA");
await browser.close();
