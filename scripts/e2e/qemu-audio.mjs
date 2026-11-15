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
// The guest is driven through its qemu-guest-agent, not the keyboard: boot is
// "ready" when the agent answers (not when the screen stops changing, which a
// late kernel message fakes), and the PIT is programmed with one guest-exec
// (typed commands lost keys during boot on a starved runner and left the
// shell inside an open quote). yore.machines.audioDebug is on, so a failure
// log says whether QEMU's ring ever filled and whether the worker pumped it.
//
// Usage: node scripts/e2e/qemu-audio.mjs [port]   (dev-server.py already up)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8935";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);
const T0 = Date.now();
/** @param {string} msg */
const stamp = (msg) => {
  console.log(`[+${((Date.now() - T0) / 1000).toFixed(1)}s] ${msg}`);
};
page.on("console", (m) => {
  const t = m.text();
  if (t.includes("[machines-audio")) stamp(t);
  else if (/error/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.addInitScript(() => {
  localStorage.setItem("yore.machines.audioDebug", "1");
});
await page.goto(`${BASE}/?user=E2E&saver=0&welcome=0`, { waitUntil: "domcontentloaded" });
await page.evaluate(async () => {
  await navigator.serviceWorker.register(new URL("/sw.js", location.href), {
    type: "module",
    updateViaCache: "none",
  });
  await navigator.serviceWorker.ready;
});
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!navigator.serviceWorker.controller, { timeout: 20_000 });
// The service worker can control the page before the shell installs its UI
// environment. Wait for that dependency before constructing a guest surface.
const desktopDeadline = Date.now() + 30_000;
for (;;) {
  const ready = await page.evaluate(async () => {
    const { desktopEnvironment } =
      await import("/sdk/system/environment/internal/ui-environment.ts");
    try {
      desktopEnvironment();
      return true;
    } catch {
      return false;
    }
  });
  if (ready) break;
  if (Date.now() >= desktopDeadline) fail("desktop UI did not initialize within 30 seconds");
  await page.waitForTimeout(100);
}

// Instrument the qemu audio bridge: wrap the shared AudioContext's
// createBuffer so every scheduled chunk bumps a tally with its peak amplitude
// (silence vs. a real tone). This proves PCM crossed worker→host→AudioContext.
await page.evaluate(async () => {
  const { ensureAudio } = await import("/sdk/platform/audio.ts");
  const { getAudioCtx } = await import("/sdk/platform/web-audio.ts");
  ensureAudio();
  const ctx = getAudioCtx();
  if (!ctx) throw new Error("AudioContext was not initialized");
  const tally = { chunks: 0, frames: 0, peak: 0 };
  window.__audio = tally;
  const orig = ctx.createBuffer.bind(ctx);
  ctx.createBuffer = (channels, frames, rate) => {
    const buf = orig(channels, frames, rate);
    const origCopy = buf.copyToChannel.bind(buf);
    const origGet = buf.getChannelData.bind(buf);
    /** @param {Float32Array} d */
    const sample = (d) => {
      let p = 0;
      for (let i = 0; i < d.length; i += 7) p = Math.max(p, Math.abs(d[i]));
      tally.peak = Math.max(tally.peak, p);
    };
    // The audio seam fills buffers via copyToChannel (#807); older code wrote
    // through getChannelData — instrument BOTH so the peak tally sees the
    // samples whichever write API fills the buffer.
    {
      buf.copyToChannel = (data, ch, start) => {
        sample(data);
        origCopy(data, ch, start);
      };
    }
    buf.getChannelData = (ch) => {
      const d = origGet(ch);
      queueMicrotask(() => {
        sample(d);
      });
      return d;
    };
    tally.chunks++;
    tally.frames += frames;
    return buf;
  };
});

// Boot the vendored x86_64 QEMU guest (all assets local) straight through the
// backend, as Machines does, and keep its handle for the guest agent.
await page.evaluate(async () => {
  const { qemuBackend } = await import("/apps/machines/backends/qemu.ts");
  const { Box, Surface } = await import("/sdk/gui/toolkit.ts");
  const { desktopEnvironment } = await import("/sdk/system/environment/internal/ui-environment.ts");
  const { createQgaClient } = await import("/apps/machines/guest-agent/qga.ts");
  const profile = qemuBackend.catalog().find((p) => p.id === "qemu-linux-x86_64");
  if (!profile) throw new Error("qemu-linux-x86_64 profile is missing");
  const host = new Box().w(720).h(400);
  const stage = new Surface({ shadow: false })
    .fixed()
    .left(0)
    .top(0)
    .children([host])
    .open(desktopEnvironment());
  const handle = await qemuBackend.boot(host, profile, null, () => {});
  const channel = handle.serial(1);
  if (!channel) throw new Error("the qemu-linux-x86_64 profile has no guest-agent channel");
  window.__qa = { handle, stage, qga: createQgaClient(channel) };
});
stamp("qemu worker constructed; waiting for the guest agent…");

// Ready = qemu-ga answers a resync (it starts at the end of rcS).
let ready = false;
const bootDeadline = Date.now() + 240_000;
while (!ready && Date.now() < bootDeadline) {
  ready = await page.evaluate(() => {
    const fixture = window.__qa;
    if (!fixture) throw new Error("QEMU audio fixture is missing");
    return fixture.qga.sync({ timeoutMs: 3000 }).then(
      () => true,
      () => false,
    );
  });
}
if (!ready) fail("the guest agent never answered (boot timeout)");
stamp("guest agent answered");

/** Run a shell line in the guest via guest-exec; resolves with its exit code. @param {string} line */
const guestSh = (line) =>
  page.evaluate(async (cmd) => {
    const fixture = window.__qa;
    if (!fixture) throw new Error("QEMU audio fixture is missing");
    const { qga } = fixture;
    const { pid } = await qga.exec("/bin/sh", ["-c", cmd]);
    for (let i = 0; i < 100; i++) {
      const st = await qga.execStatus(pid);
      if (st.exited) return { code: st.exitcode ?? -1, err: new TextDecoder().decode(st.errData) };
      await new Promise((r) => setTimeout(r, 100));
    }
    return { code: -1, err: "still running after 10 s" };
  }, line);

// The guest kernel has no PC-speaker input driver (CONFIG_INPUT_PCSPKR off), so
// the console bell is a no-op. Instead program the i8253 PIT + speaker gate
// DIRECTLY through /dev/port (CONFIG_DEVPORT=y): channel 2, mode 3 (square) at
// ~1 kHz, then raise the port-61h gate. QEMU's pcspk device (routed to the
// `snd` wasm audiodev via -machine pcspk-audiodev) then generates the tone into
// the PCM ring. dd seek=<port> addresses the byte at that I/O port: 67 = 0x43
// (mode 0xB6), 66 = 0x42 (divisor 1193 = 0x04A9, low byte then high), 97 = 0x61.
/** @param {string} octal @param {number} at */
const port = (octal, at) =>
  `printf '\\${octal}' | dd of=/dev/port bs=1 seek=${String(at)} count=1 2>/dev/null`;
const TONE_ON = [port("266", 67), port("251", 66), port("004", 66), port("003", 97)].join(" && ");
const TONE_OFF = port("000", 97);

let stats = { chunks: 0, frames: 0, peak: 0 };
const audioDeadline = Date.now() + 60_000;
while (Date.now() < audioDeadline) {
  const on = await guestSh(TONE_ON);
  if (on.code !== 0) fail(`programming the PIT failed (exit ${String(on.code)}): ${on.err}`);
  for (let i = 0; i < 8; i++) {
    stats = await page.evaluate(() => {
      const tally = window.__audio;
      if (!tally) throw new Error("Audio tally is missing");
      return tally;
    });
    if (stats.chunks > 0 && stats.peak > 0.01) break;
    await page.waitForTimeout(500);
  }
  if (stats.chunks > 0 && stats.peak > 0.01) break;
  await guestSh(TONE_OFF);
}
await guestSh(TONE_OFF);
await page.screenshot({ path: `${SHOT_DIR}/qemu-audio-verified.png` });
console.log(`audio bridge tally: ${JSON.stringify(stats)}`);
if (!(stats.chunks > 0 && stats.peak > 0.01)) {
  fail(
    `no non-silent PCM reached the bridge (chunks=${String(stats.chunks)}, peak=${String(stats.peak)}) — see the [machines-audio qemu] lines above`,
  );
}
console.log(
  `E2E PASS: guest PC speaker → wasm audiodev ring → bridge (${String(stats.chunks)} chunks, peak ${stats.peak.toFixed(3)})`,
);
await page.evaluate(async () => {
  const fixture = window.__qa;
  if (!fixture) throw new Error("QEMU audio fixture is missing");
  await fixture.handle.destroy();
  fixture.stage.dispose();
});
await browser.close();
