// Phase 2 sub-step 2a smoke: boot vendored Greenfield in pc, launch the
// prebuilt web:// wl-eyes, and confirm a yore-window's canvas paints the eyes.
import { chromium } from "playwright";

const PORT = process.env.PORT || "8231";
const BASE = `http://localhost:${PORT}`;
const OUT = process.env.OUT || "/tmp/wayland-smoke.png";

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });

page.on("console", (m) => console.log(`[page:${m.type()}]`, m.text()));
page.on("pageerror", (e) => console.log("[pageerror]", e.message));

// Skip the Log On panel; mocknet not needed (web:// is local).
await page.goto(`${BASE}/index.html?user=Eric`, { waitUntil: "load" });
await page.waitForTimeout(1500);

// Boot the compositor + launch wl-eyes from the live module.
const launchResult = await page.evaluate(async () => {
  const mod = await import("/sdk/platform/renderer/dom/vendors/wayland/compositor.ts");
  const host = await import("/sdk/lib/linux/internal/wayland-window-host.ts");
  const comp = await mod.getWaylandCompositor(host.waylandWindowHost);
  const url = new URL("/vendor/greenfield/samples/wl-eyes/eyes.html", document.baseURI);
  const app = comp.launchWebApp(url);
  return { ok: true, hasSession: !!comp.session, state: app?.state ?? null };
});
console.log("launch result:", JSON.stringify(launchResult));

// Wait for a surface → yore-window to appear and its canvas to paint.
let painted = null;
for (let i = 0; i < 40; i++) {
  await page.waitForTimeout(500);
  painted = await page.evaluate(() => {
    const wins = Array.from(document.querySelectorAll('.yore-window[app="linux"]'));
    for (const win of wins) {
      const canvas = win.$root?.querySelector("canvas");
      if (!canvas || !canvas.width || !canvas.height) continue;
      // Sample pixels: are any non-transparent / non-uniform?
      const off = document.createElement("canvas");
      off.width = canvas.width;
      off.height = canvas.height;
      const octx = off.getContext("2d");
      octx.drawImage(canvas, 0, 0);
      let data;
      try {
        data = octx.getImageData(0, 0, off.width, off.height).data;
      } catch {
        continue;
      }
      let nonZero = 0;
      let first = null;
      let varied = false;
      for (let p = 0; p < data.length; p += 4) {
        const a = data[p + 3];
        if (a !== 0) nonZero++;
        const px = `${data[p]},${data[p + 1]},${data[p + 2]},${a}`;
        if (first === null) first = px;
        else if (px !== first) varied = true;
      }
      if (nonZero > 0 && varied) {
        return {
          w: canvas.width,
          h: canvas.height,
          nonZero,
          total: data.length / 4,
          name: win.getAttribute("name"),
        };
      }
    }
    return null;
  });
  if (painted) break;
}

console.log("painted:", JSON.stringify(painted));

if (painted) {
  // Screenshot just the wl-eyes yore-window.
  const winHandle = await page.evaluateHandle(() => {
    const wins = Array.from(document.querySelectorAll('.yore-window[app="linux"]'));
    return wins.find((w) => w.$root?.querySelector("canvas")?.width > 1) || wins[0];
  });
  const el = winHandle.asElement();
  if (el) await el.screenshot({ path: OUT });
  else await page.screenshot({ path: OUT });
  console.log("SMOKE PASS — screenshot", OUT);
} else {
  await page.screenshot({ path: OUT, fullPage: false });
  console.log("SMOKE FAIL — no painted canvas; screenshot", OUT);
}

await browser.close();
process.exit(painted ? 0 : 1);
