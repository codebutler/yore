// boxedwine-rootless-abi.mjs — Phase 1: /dev/yorewm SAB + ABI round-trip in-page.
// Full HWND rootless needs wineyore.drv in the FS (not shipped); this proves the
// host servicer + codec path the driver will use.
// Usage: node scripts/e2e/boxedwine-rootless-abi.mjs [baseUrl]
import { chromium } from "playwright";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage();
await page.goto(`${BASE}/?user=e2e&mocknet=1`, { waitUntil: "networkidle" });
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 60000 });

const result = await page.evaluate(async () => {
  const { encodeGuestMessage, decodeYoreMessage } = await import("/js/apps/wine/yorewm-abi.ts");
  const { createWmSab, createWmServicer } =
    await import("/js/apps/wine/engines/boxed/wm-servicer.ts");
  const sab = createWmSab(64 * 1024);
  const ctrl = new Int32Array(sab, 0, 8);
  const data = new Uint8Array(sab, 32);
  /** @type {unknown[]} */
  const msgs = [];
  const svc = createWmServicer(sab, (m) => msgs.push(m));
  const frame = encodeGuestMessage({
    type: "CREATE",
    hwnd: 0x100,
    parent: 0,
    style: 0,
    exstyle: 0,
    x: 10,
    y: 20,
    w: 320,
    h: 240,
    title: "Notepad",
  });
  data.set(frame);
  ctrl[1] = 1; // WRITE
  ctrl[7] = frame.length;
  Atomics.store(ctrl, 0, 1); // TURN_SERVICER
  svc.service();
  const back = decodeYoreMessage(frame);
  svc.close();
  return {
    status: ctrl[6],
    title: /** @type {{ title?: string }} */ (msgs[0])?.title,
    roundTrip: back?.type === "CREATE",
  };
});

if (!result.roundTrip || result.title !== "Notepad" || !(result.status > 0)) {
  console.error("FAIL", result);
  process.exit(1);
}
console.log(JSON.stringify({ ok: true, ...result }));
await browser.close();
