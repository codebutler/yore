// qemu-audio.mjs — end-to-end proof of the QEMU wasm audio path (#727): the
// guest's PC speaker (routed to the `wasm` audiodev via pcspk-audiodev) drains
// through the PCM ring to the main-thread bridge.
//
// Boots the vendored x86_64 QEMU guest (fully local — no image streaming) and
// programs the i8253 PIT speaker directly through /dev/port (the guest kernel
// has no sound drivers — CONFIG_SOUND off — and no PC-speaker input driver, so
// the console bell is a no-op; /dev/port toggles the hardware directly). QEMU's
// pcspk device, routed to the `wasm` audiodev via -machine pcspk-audiodev, then
// generates the tone into the PCM ring → the pump → the host bridge. Asserts
// non-silent PCM frames reach the AudioContext. Headless Chromium renders audio
// silently, so the bridge is instrumented (a global peak/frame tally) instead.
//
// Usage: node scripts/e2e/qemu-audio.mjs [port]   (dev-server.py already up)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8935";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);
page.on("console", (m) => {
  const t = m.text();
  if (/error/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
await page.waitForTimeout(1500);

// Instrument the qemu audio bridge: wrap the shared AudioContext's
// createBuffer so every scheduled chunk bumps a tally with its peak amplitude
// (silence vs. a real tone). This proves PCM crossed worker→host→AudioContext.
await page.evaluate(async () => {
  const { ensureAudio, getAudioCtx } = await import("/sdk/platform/audio.ts");
  ensureAudio();
  const ctx = getAudioCtx();
  window.__audio = { chunks: 0, frames: 0, peak: 0 };
  const orig = ctx.createBuffer.bind(ctx);
  ctx.createBuffer = (channels, frames, rate) => {
    const buf = orig(channels, frames, rate);
    const origCopy = buf.copyToChannel?.bind(buf);
    const origGet = buf.getChannelData.bind(buf);
    const sample = (d) => {
      let p = 0;
      for (let i = 0; i < d.length; i += 7) p = Math.max(p, Math.abs(d[i]));
      window.__audio.peak = Math.max(window.__audio.peak, p);
    };
    // The audio seam fills buffers via copyToChannel (#807); older code wrote
    // through getChannelData — instrument BOTH so the peak tally sees the
    // samples whichever write API fills the buffer.
    if (origCopy) {
      buf.copyToChannel = (data, ch, start) => {
        sample(data);
        return origCopy(data, ch, start);
      };
    }
    buf.getChannelData = (ch) => {
      const d = origGet(ch);
      queueMicrotask(() => sample(d));
      return d;
    };
    window.__audio.chunks++;
    window.__audio.frames += frames;
    return buf;
  };
});

// Kill boot-seeded windows that intercept clicks.
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  for (const id of ["tips", "stickies"]) {
    try {
      await reg.killApp(id);
    } catch {
      /* not running */
    }
  }
});

// Boot the vendored x86_64 QEMU guest (all assets local).
await page.evaluate(async () => {
  const store = await import("/js/apps/machines/store.ts");
  await store.createVm({
    name: "E2E QemuAudio",
    backendId: "qemu",
    profileId: "qemu-linux-x86_64",
  });
  const reg = await import("/js/app-registry.ts");
  await reg.openApp("machines");
});
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E QemuAudio").first().click();
await manager.getByText("Start", { exact: true }).click();
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 30_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.yore-window[app="machines"]')].find((w) =>
    w.$root?.querySelector("canvas"),
  );
  window.__vmWin = vm;
  window.__vmCanvas = vm.$root.querySelector("canvas");
  vm.classList.add("active");
});
console.log("qemu worker constructed; waiting for guest boot…");

// Readiness (qemu-vnet's proven probe): a dense full-frame hash + "press Enter,
// see if the console changes" — a live shell echoes a new prompt line, a
// not-yet-ready console doesn't. A plain settle fires too early (mid-boot gaps).
async function canvasHash() {
  return page.evaluate(() => {
    const c = window.__vmCanvas;
    const ctx = c.getContext("2d");
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let h = 0;
    for (let i = 0; i < d.length; i += 4) h = (h * 31 + d[i]) | 0;
    return h;
  });
}
let interactive = false;
const deadline = Date.now() + 240_000;
while (Date.now() < deadline) {
  await page.evaluate(() => {
    window.__vmWin.classList.add("active");
    window.__vmCanvas.focus();
  });
  const pre = await canvasHash();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(2500);
  if (pre !== 0 && (await canvasHash()) !== pre) {
    interactive = true;
    break;
  }
}
if (!interactive) fail("guest shell never became interactive (boot timeout)");
console.log("guest shell interactive");

// The guest kernel has no PC-speaker input driver (CONFIG_INPUT_PCSPKR off), so
// the console bell is a no-op. Instead program the i8253 PIT + speaker gate
// DIRECTLY through /dev/port (CONFIG_DEVPORT=y): channel 2, mode 3 (square) at
// ~1 kHz, then raise the port-61h gate. QEMU's pcspk device (routed to the
// `snd` wasm audiodev via -machine pcspk-audiodev) then generates the tone into
// the PCM ring. dd seek=<port> addresses the byte at that I/O port.
// (A `SHIFTED` lookup table used to sit here, dead since guestType grew the
// explicit chain below. It was also WRONG — it mapped "|" to a bare
// "Backslash", so wiring it back in would type `\` instead of `|`.)
async function guestType(s) {
  for (const ch of s) {
    if (/[A-Z]/.test(ch)) await page.keyboard.press(`Shift+Key${ch}`);
    else if (ch === "|") await page.keyboard.press("Shift+Backslash");
    else if (ch === "'") await page.keyboard.press("Quote");
    else if (ch === "\\") await page.keyboard.press("Backslash");
    else if (ch === "=") await page.keyboard.press("Equal");
    else if (ch === ";") await page.keyboard.press("Semicolon");
    else if (ch === "/") await page.keyboard.press("Slash");
    else if (ch === " ") await page.keyboard.press("Space");
    else await page.keyboard.press(ch);
    await page.waitForTimeout(35);
  }
}
async function guestRun(cmd, settleMs = 1200) {
  await page.evaluate(() => {
    window.__vmWin.classList.add("active");
    window.__vmCanvas.focus();
  });
  await guestType(cmd);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(settleMs);
}
// Program a ~1 kHz tone: PIT ch2 mode-3 (0xB6→port 0x43), divisor 1193=0x04A9
// (lo 0xA9, hi 0x04 → port 0x42), then raise the port-0x61 speaker gate
// (0x03). Quoted printf so the shell keeps the octal escape. dd seek=<decimal
// port> writes the byte at that I/O port via /dev/port.
const SET_PIT = "printf '\\266'|dd of=/dev/port bs=1 seek=67 count=1";
const DIV_LO = "printf '\\251'|dd of=/dev/port bs=1 seek=66 count=1";
const DIV_HI = "printf '\\004'|dd of=/dev/port bs=1 seek=66 count=1";
const GATE_ON = "printf '\\003'|dd of=/dev/port bs=1 seek=97 count=1";
const GATE_OFF = "printf '\\000'|dd of=/dev/port bs=1 seek=97 count=1";
let stats = { chunks: 0, frames: 0, peak: 0 };
const audioDeadline = Date.now() + 60_000;
while (Date.now() < audioDeadline) {
  // Start every attempt from a clean prompt. The readiness probe can pass on
  // a late kernel message ("random: crng init done") rather than the shell,
  // and keys typed into the rest of boot get dropped: once the `\` of
  // '\266' went missing, the unclosed quote left ash at its `>` continuation
  // prompt and every retry was typed into the string (seen in 1 of 3 solo
  // runs). ^C abandons whatever line is open.
  await page.evaluate(() => window.__vmCanvas.focus());
  await page.keyboard.press("Control+c");
  await page.waitForTimeout(300);
  await guestRun(SET_PIT, 500);
  await guestRun(DIV_LO, 500);
  await guestRun(DIV_HI, 500);
  await guestRun(GATE_ON, 500); // tone starts here, sustains until gate off
  for (let i = 0; i < 4; i++) {
    stats = await page.evaluate(() => window.__audio);
    if (stats.chunks > 0 && stats.peak > 0.01) break;
    await page.waitForTimeout(1000);
  }
  if (stats.chunks > 0 && stats.peak > 0.01) break;
  await guestRun(GATE_OFF, 400);
}
await guestRun(GATE_OFF, 300);
const vmWin = page.locator('.yore-window[app="machines"]').last();
await vmWin.screenshot({ path: `${SHOT_DIR}/qemu-audio-verified.png` });
console.log(`audio bridge tally: ${JSON.stringify(stats)}`);
if (!(stats.chunks > 0 && stats.peak > 0.01)) {
  fail(
    `no non-silent PCM reached the bridge (chunks=${stats.chunks}, peak=${stats.peak}) — see qemu-audio-verified.png`,
  );
}
console.log(
  `E2E PASS: guest PC speaker → wasm audiodev ring → bridge (${stats.chunks} chunks, peak ${stats.peak.toFixed(3)})`,
);
await browser.close();
process.exit(0);
