/** @import {ConsoleMessage} from "playwright" */
/** @import {getStatus} from "../../sdk/system/vnet.ts" */
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
// qemu-vnet.mjs — end-to-end proof of the QEMU backend's guest integration.
//
// Boots the vendored 64-bit Linux profile (qemu backend), whose rcS runs
// udhcpc + qemu-ga automatically, then exercises, in order:
//   1. udhcpc lease landed (eth0 has the 10.0.2.x address)      [#428 Phase 1]
//   2. mount -t 9p -o trans=tcp :564 → write a file → host VFS sees it
//      (proves TCP end to end through the -netdev wasm NIC)     [#428 Phase 1]
//   3. Power Off → qemu-ga answers → "shutting down…"           [#436 Phase 2]
//   4. clipboard: browser→hub push owns the qemu clipboard peer [#428 Phase 3]
//
// (4) boots a fresh backend instance directly (after the manager VM is closed)
// and probes the qemu clipboard hub — the browser→guest half runs entirely in
// host+engine code, so it needs no GUI guest. The guest→browser half needs a
// guest running spice-vdagent under a display server (a GUI guest — deferred
// with the Windows/desktop profile), so it isn't exercised here.
//
// (1) and (2) run in the guest through its qemu-guest-agent (guest-exec), and
// boot counts as done when the agent answers: no keyboard, no screen-change
// heuristics, so a slow host only makes it slower.
//
// Usage: node scripts/e2e/qemu-vnet.mjs [port]
// (expects dev-server.py already running on the port; default 8931)

import { chromium } from "playwright";
import { suppressBootWindows } from "./lib/quiet-desktop.mjs";

const PORT = process.argv[2] || "8931";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";
const FILE_TOKEN = `hello-from-qemu-net-${Math.random().toString(36).slice(2, 8)}`;

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
// Boot windows (Tips / welcome sticky) composite above app windows and eat
// clicks; sweep them continuously instead of once (see lib/quiet-desktop.mjs).
await suppressBootWindows(page);
await page.addInitScript(installBrowserInspection);
const T0 = Date.now();
/** @param {string} msg */
const stamp = (msg) => {
  console.log(`[+${((Date.now() - T0) / 1000).toFixed(1)}s] ${msg}`);
};
// Heartbeat while awaiting page work that has no timeout of its own. The job is
// killed at run-parallel's bound; these lines are what its log then shows.
/** @template T @param {string} what @param {Promise<T>} promise @returns {Promise<T>} */
async function watched(what, promise) {
  const started = Date.now();
  const beat = setInterval(() => {
    stamp(`still waiting on ${what} (${String(Math.round((Date.now() - started) / 1000))}s)`);
  }, 20_000);
  try {
    return await promise;
  } finally {
    clearInterval(beat);
  }
}
/** @param {ConsoleMessage} m */
const onConsole = (m) => {
  const t = m.text();
  if (/^\[(machines-teardown|qemu-vnet)\]/.test(t)) stamp(`[page] ${t}`);
  else if (/error|warn/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
};
page.on("console", onConsole);
// Trace the powered-off VM's flush + teardown stages (apps/machines/index.ts).
await page.addInitScript(() => {
  localStorage.setItem("yore.machines.teardownDebug", "1");
});
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
// Machines is a .ts app — the page must be SW-controlled before openApp fires
// the manifest's import("./index.ts") thunk (same dance as
// machines-guest-services.mjs; see the comment there).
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

// ── 1. vnet up + 9P listening ────────────────────────────────────────────────
// Host services register their listeners asynchronously after boot, so poll
// rather than reading getStatus() once — a single read right after enable()
// races the 9P/Ctl registration (seen failing on #839 while its sibling run
// in the same job passed).
const status = await page.evaluate(async () => {
  const vnet = await import("/sdk/system/vnet.ts");
  await vnet.enable({ persist: false });
  /** @param {ReturnType<typeof getStatus>} s */
  const listening = (s) => Object.fromEntries(s.services.map((x) => [x.port, x.listening]));
  let s = vnet.getStatus();
  for (let i = 0; i < 60 && !listening(s)[564]; i++) {
    await new Promise((r) => setTimeout(r, 250));
    s = vnet.getStatus();
  }
  return s;
});
console.log("vnet status:", JSON.stringify(status));
if (!status.enabled) fail("vnet did not enable");
const svc = Object.fromEntries(status.services.map((s) => [s.port, s.listening]));
if (!svc[564]) fail("9P service not listening on 564");

// ── 2. boot the vendored 64-bit Linux guest via the real qemu backend ───────
// Keep the handle Machines' Start creates, so the test can talk to the guest
// through its qemu-guest-agent (below) rather than the keyboard.
await page.evaluate(async () => {
  const { qemuBackend } = await import("/apps/machines/backends/qemu.ts");
  const boot = qemuBackend.boot.bind(qemuBackend);
  qemuBackend.boot = async (...args) => {
    const handle = await boot(...args);
    window.__qemuHandle = handle;
    return handle;
  };
});
await page.evaluate(async () => {
  const store = await import("/apps/machines/store.ts");
  await store.createVm({ name: "E2E QemuNet", backendId: "qemu", profileId: "qemu-linux-x86_64" });
  const reg = await import("/sdk/system/apps.ts");
  await reg.openApp("machines");
});
const manager = page.locator('.yore-window[app="machines"][name="Machines"]');
await manager.getByText("E2E QemuNet").first().click();
await manager.getByText("Start", { exact: true }).click();
await page.locator('.yore-window[app="machines"] canvas').waitFor({ timeout: 60_000 });
await page.evaluate(() => {
  const vm = [...document.querySelectorAll('.yore-window[app="machines"]')].find((w) =>
    window.__pcE2E?.root(w)?.querySelector("canvas"),
  );
  if (!vm) throw new Error("no canvas in VM window");
  const mountedCanvas = window.__pcE2E?.root(vm)?.querySelector("canvas");
  if (!mountedCanvas || !(vm instanceof HTMLElement))
    throw new Error("QEMU window/canvas is missing");
  window.__vmWin = vm;
  window.__vmCanvas = mountedCanvas;
});
console.log("qemu worker constructed; waiting for guest boot…");

const canvas = page.locator("canvas").last();

// Readiness = the guest agent answers. A screen that stops changing, or one
// that changes after Enter, was the old probe; a late kernel message faked
// it, and commands typed into the rest of boot lost keys (#1132's "/mnt/yore
// write not visible"). qemu-ga starts at the end of rcS, after udhcpc.
await page.waitForFunction(() => !!window.__qemuHandle?.serial(1), undefined, {
  timeout: 60_000,
});
await page.evaluate(async () => {
  const { createQgaClient } = await import("/apps/machines/guest-agent/qga.ts");
  const channel = window.__qemuHandle?.serial(1);
  if (!channel) throw new Error("QEMU guest-agent channel is missing");
  window.__qga = createQgaClient(channel);
});
let ready = false;
const bootDeadline = Date.now() + 240_000;
while (!ready && Date.now() < bootDeadline) {
  ready = await page.evaluate(() => {
    const qga = window.__qga;
    if (!qga) throw new Error("QEMU guest agent is missing");
    return qga.sync({ timeoutMs: 3000 }).then(
      () => true,
      () => false,
    );
  });
}
if (!ready) fail("the guest agent never answered (boot timeout)");
await canvas.screenshot({ path: `${SHOT_DIR}/qemu-net-booted.png` });
stamp("guest agent answered; screenshot: qemu-net-booted.png");

/** Run a shell line in the guest via guest-exec: { code, out, err }. @param {string} line */
const guestSh = (line) =>
  page.evaluate(async (cmd) => {
    const qga = window.__qga;
    if (!qga) throw new Error("QEMU guest agent is missing");
    const { pid } = await qga.exec("/bin/sh", ["-c", cmd]);
    /** @param {Uint8Array|undefined} b */
    const text = (b) => (b ? new TextDecoder().decode(b) : "");
    for (let i = 0; i < 300; i++) {
      const st = await qga.execStatus(pid);
      if (st.exited)
        return { code: st.exitcode ?? -1, out: text(st.outData), err: text(st.errData) };
      await new Promise((r) => setTimeout(r, 100));
    }
    return { code: -1, out: "", err: "still running after 30 s" };
  }, line);

// DHCP: rcS backgrounds udhcpc at boot. The lease is the proof: eth0 has a
// 10.0.2.x address.
let lease = "";
for (const end = Date.now() + 60_000; Date.now() < end; ) {
  const r = await guestSh("ip -4 addr show eth0");
  lease = /inet (10\.0\.2\.\d+)/.exec(r.out)?.[1] ?? "";
  if (lease) break;
  await guestSh("udhcpc -i eth0 -n -q");
}
await canvas.screenshot({ path: `${SHOT_DIR}/qemu-net-dhcp.png` });
if (!lease) fail("the guest never got a DHCP lease on eth0");
stamp(`guest has DHCP lease → eth0 = ${lease}`);

// /mnt/yore auto-mount (#428 Phase 4): rcS mounts pc's 9P export at /mnt/yore
// once DHCP is up. Wait for the mount itself, then write a file through it and
// confirm the host VFS sees it (proves 9p-over-TCP end to end AND the
// zero-config auto-mount).
let mounted = false;
for (const end = Date.now() + 60_000; !mounted && Date.now() < end; ) {
  mounted = (await guestSh("grep -q ' /mnt/yore ' /proc/mounts")).code === 0;
  if (!mounted) await page.waitForTimeout(1000);
}
if (!mounted) fail("/mnt/yore never auto-mounted");
const wrote = await guestSh(`echo ${FILE_TOKEN} > /mnt/yore/Home/from-qemu-net.txt`);
if (wrote.code !== 0)
  fail(`writing through /mnt/yore failed (exit ${String(wrote.code)}): ${wrote.err}`);

let text = null;
for (const end = Date.now() + 20_000; Date.now() < end; ) {
  text = await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    const entry = await vfs.stat("/Home/from-qemu-net.txt");
    if (!entry) return null;
    const blob = await vfs.readBlob("/Home/from-qemu-net.txt");
    return (await blob.text()).trim();
  });
  if (text === FILE_TOKEN) break;
  await page.waitForTimeout(500);
}
await canvas.screenshot({ path: `${SHOT_DIR}/qemu-net-9p.png` });
if (text !== FILE_TOKEN) {
  fail(`/mnt/yore auto-mount write not visible on host (got: ${JSON.stringify(text)})`);
}
// Power Off's own agent client takes the channel over from here.
await page.evaluate(() => {
  const qga = window.__qga;
  if (!qga) throw new Error("QEMU guest agent is missing");
  qga.dispose();
});
console.log(`OK: guest wrote ${JSON.stringify(text)} into pc's VFS via the /mnt/yore auto-mount`);

// ── 4. clean Power Off via qemu-guest-agent (#436) ──────────────────────────
// Click the VM window's Power Off button. The host probes qemu-ga on the
// org.qemu.guest_agent.0 virtio-serial channel; when the agent answers, the
// status bar flips to "shutting down…" — that transition IS the proof of a
// QGA sync+shutdown round trip (no agent → immediate hard stop, no such
// status). The window then closes after the grace period.
// The status bar is a toolkit StatusBar (a plain div) — match on the window's
// text rather than a tag.
const statusText = () =>
  page.evaluate(() => window.__pcE2E?.root(window.__vmWin)?.textContent ?? "");
// Scope to the VM window — the manager window has its own power button.
await page
  .locator('.yore-window[app="machines"]:not([name="Machines"]) button:has(.px-power)')
  .click();
let sawShutdown = false;
for (const end = Date.now() + 15_000; Date.now() < end; ) {
  const s = await statusText();
  if (/shutting down/i.test(s)) {
    sawShutdown = true;
    break;
  }
  await page.waitForTimeout(300);
}
if (!sawShutdown) fail("Power Off never reached 'shutting down…' — qemu-ga did not answer");
await page.screenshot({ path: `${SHOT_DIR}/qemu-ga-shutdown.png` });
// The VM window must close (grace period, then closeWindow).
await page
  .waitForFunction(() => !window.__vmWin?.isConnected, { timeout: 30_000 })
  .catch(() => {
    fail("VM window did not close after guest shutdown");
  });
console.log("OK: qemu-ga answered — clean shutdown ran before the stop");
// The window closes BEFORE the VM is gone: Machines then flushes the disk,
// saves the snapshot and destroys the backend, and only then releases the
// VM's Web Lock. Wait for the lock, so the teardown finishes (and is checked)
// before this page goes away.
// (Polled from here: waitForFunction takes an async predicate's Promise as
// truthy and returns at once.)
const vmLockHeld = () =>
  page.evaluate(async () => {
    const { held = [] } = await navigator.locks.query();
    return held.some((l) => l.name?.startsWith("yore.machines.vm:"));
  });
stamp("waiting for the powered-off VM to finish tearing down");
for (const end = Date.now() + 60_000; await watched("navigator.locks.query", vmLockHeld()); ) {
  if (Date.now() > end)
    fail("the powered-off VM never finished tearing down (its lock is still held)");
  await page.waitForTimeout(250);
}
stamp("VM lock released");
// …and give step 5 a page of its own. The lock is released before the memory:
// a destroyed QEMU worker holds its ~1.6 GB (512 MB guest, 500 MB TB cache,
// JIT) for another ~2.3 s while Chromium tears it down (measured: destroy()
// resolves in <50 ms, the renderer drops at 2.1–2.3 s; terminating the
// pthreads first does not shorten it, and measureUserAgentSpecificMemory()
// never resolves headless). Booting straight into that tail put two QEMUs in
// one renderer — 2.8 GB — which is what lost the browser here under CI (the
// runner container's 4500 MiB cap, #1098). Closing the page ends its renderer
// process, which returns the memory at once.
await page.close();
page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await suppressBootWindows(page);
await page.addInitScript(installBrowserInspection);
page.on("console", onConsole);
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
// SW control alone is not enough: the probe mounts through the desktop's UI
// environment, which exists once the shell has booted (the taskbar is up).
await page.waitForFunction(
  () => !!navigator.serviceWorker.controller && !!document.querySelector("#yore-taskbar"),
  undefined,
  { timeout: 60_000 },
);
stamp("fresh page up; booting a fresh qemu backend for the clipboard probe");

// ── 5. clipboard browser→hub via the qemu clipboard peer (#428 Phase 3) ─────
// Boot a fresh backend instance directly (the manager VM is gone now), stub
// the browser clipboard to a known token, click the guest canvas (a user
// gesture → the backend pulls navigator.clipboard into the guest), then probe
// the qemu clipboard hub: our peer must own the CLIPBOARD selection, proving
// text traveled browser → clip-in → CTL_CLIP_SET → qemu_clipboard hub. The
// guest→browser direction needs a GUI guest running spice-vdagent, so it's not
// exercised here.
const CLIP_TOKEN = `clip-${Math.random().toString(36).slice(2, 8)}`;
const clipOwns = await watched(
  "the clipboard-probe boot",
  page.evaluate(async (token) => {
    const { qemuBackend } = await import("/apps/machines/backends/qemu.ts");
    const { Box, Surface } = await import("/sdk/gui/toolkit.ts");
    const { desktopEnvironment } =
      await import("/sdk/system/environment/internal/ui-environment.ts");
    const profile = qemuBackend.catalog().find((p) => p.id === "qemu-linux-x86_64");
    if (!profile) throw new Error("qemu-linux-x86_64 profile is missing");
    // Mount through the toolkit: widgets no longer hand out their element
    // (`__deprecated_el` is gone), so a body-level Surface hosts the container.
    const containerWidget = new Box().w(720).h(400);
    const stage = new Surface({ shadow: false })
      .fixed()
      .left(0)
      .top(0)
      .children([containerWidget])
      .open(desktopEnvironment());
    // Deterministic clipboard source (headless readText would otherwise reject).
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: () => Promise.resolve(token), writeText: () => Promise.resolve() },
    });
    console.log("[qemu-vnet] booting the clipboard-probe qemu");
    const handle = await qemuBackend.boot(containerWidget, profile, null, () => {});
    console.log("[qemu-vnet] clipboard-probe qemu booted");
    const canvas = [...document.querySelectorAll("body > * canvas")].find(
      (c) => c instanceof HTMLCanvasElement && !c.closest(".yore-window") && c.width === 720,
    );
    if (!(canvas instanceof HTMLCanvasElement)) throw new Error("qemu boot mounted no canvas");
    canvas.focus();
    // Retry: re-click (each is a fresh clipboard pull) and re-probe until the
    // hub reflects ownership — the display-refresh drain can lag a slow boot.
    let owns = false;
    for (let i = 0; i < 10 && !owns; i++) {
      // The backend consumes the platform PointerSample stream (pointerdown) —
      // a real user click fires pointer events; mirror that here (#807 port).
      canvas.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }),
      );
      await new Promise((r) => setTimeout(r, 700));
      owns = await handle.clipboardOwnsProbe();
      console.log("[qemu-vnet] clipboard probe", i, owns);
    }
    console.log("[qemu-vnet] clipboard probe owns:", owns, "— destroying");
    await handle.destroy();
    stage.dispose();
    return owns;
  }, CLIP_TOKEN),
);
if (!clipOwns) fail("clipboard browser→hub did not take ownership of the qemu clipboard peer");
console.log("OK: browser clipboard pushed into the guest clipboard hub (peer owns)");

await browser.close();
console.log("E2E PASS");
