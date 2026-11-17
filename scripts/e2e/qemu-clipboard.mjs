// qemu-clipboard.mjs — end-to-end proof of the QEMU backend's GUEST→BROWSER
// clipboard path (#641, item 4). The sibling qemu-vnet.mjs covers the
// browser→hub half (no GUI guest needed); this covers the other direction,
// which genuinely needs a guest running spice-vdagent under a display server.
//
// It boots the vendored qemu-linux-x86_64 profile — which already carries the
// stock qemu-vdagent chardev on com.redhat.spice.0 — but swaps the busybox
// rootfs for the purpose-built rootfs-clip.bin (Xvfb + spice-vdagentd +
// spice-vdagent + xclip; see scripts/e2e/clipboard-guest/). The guest parks the
// token PC-CLIP-641-OK on its X CLIPBOARD selection; spice-vdagent forwards the
// grab over the virtio port → qemu's clipboard hub → the vendored
// QemuClipboardPeer → the host, which calls navigator.clipboard.writeText().
// We stub writeText to capture it: seeing the token IS the end-to-end proof.
//
// Prereq: build the guest rootfs once —
//   DOCKER_BUILD_FLAGS=--network=host scripts/e2e/clipboard-guest/build.sh
// then start dev-server.py and run: node scripts/e2e/qemu-clipboard.mjs [port]

import { chromium } from "playwright";

const PORT = process.argv[2] || "8931";
const BASE = `http://localhost:${PORT}`;
const SHOT_DIR = process.env.SHOT_DIR || "/tmp";
const TOKEN = "PC-CLIP-641-OK";
const BOOT_BUDGET_MS = Number(process.env.BOOT_BUDGET_MS || 300_000);

/** @param {string} msg */
function fail(msg) {
  console.error(`E2E FAIL: ${msg}`);
  process.exit(1);
}

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on("console", (m) => {
  const t = m.text();
  if (/error|warn/i.test(m.type()) && !/favicon|Autoplay/.test(t))
    console.log(`[page:${m.type()}] ${t}`);
});
await page.goto(`${BASE}/?user=E2E`, { waitUntil: "domcontentloaded" });
// Machines is a .ts app — the page must be SW-controlled before the dynamic
// import() thunks fire (same dance as qemu-vnet.mjs).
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

console.log("booting qemu-linux-x86_64 with the clipboard rootfs (Xvfb + spice-vdagent)…");
await page.evaluate(async () => {
  const { qemuBackend } = await import("/apps/machines/backends/qemu.ts");
  const base = qemuBackend.catalog().find((p) => p.id === "qemu-linux-x86_64");
  if (!base) throw new Error("qemu-linux-x86_64 profile is missing");
  // Clone the profile and swap in the clipboard rootfs + an init that starts
  // the SPICE agents. Everything else (the vdagent chardev, absPointer, memory)
  // carries over untouched.
  const profile = structuredClone(base);
  const c = profile.config;
  const pack = c.pack,
    args = c.args;
  if (
    !Array.isArray(pack) ||
    !pack.every((/** @type {unknown} */ item) => typeof item === "string") ||
    !Array.isArray(args) ||
    !args.every((/** @type {unknown} */ item) => typeof item === "string")
  )
    throw new Error("QEMU profile requires string pack and argument arrays");
  c.pack = [...pack, "rootfs-clip.bin"];
  c.args = args.map((a) => {
    if (a === "file=/pack/rootfs.bin" || a === "if=virtio,format=raw,file=/pack/rootfs.bin")
      return a.replace("rootfs.bin", "rootfs-clip.bin");
    if (a === "root=/dev/vda rootwait rw")
      return "root=/dev/vda rootwait rw init=/init console=tty0";
    return a;
  });
  // The guest doesn't run qemu-ga; don't let the host wait on it.
  c.guestAgent = false;

  const { Box, Surface } = await import("/sdk/gui/toolkit.ts");
  const { desktopEnvironment } = await import("/sdk/system/environment/internal/ui-environment.ts");
  const containerWidget = new Box().fixed().left(0).top(0).w(720).h(480).z(99999);
  const stage = new Surface({ shadow: false })
    .fixed()
    .left(0)
    .top(0)
    .children([containerWidget])
    .open(desktopEnvironment());

  // Capture every guest→browser clipboard delivery.
  /** @type {string[]} */
  const writes = [];
  window.__clipWrites = writes;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      readText: () => Promise.resolve(""),
      /** @param {string} t */
      writeText: (t) => {
        writes.push(t);
        return Promise.resolve();
      },
    },
  });

  window.__handle = await qemuBackend.boot(containerWidget, profile, null, () => {});
  window.__containerWidget = containerWidget;
  window.__qemuClipboardStage = stage;
});

const canvas = page.locator("canvas").last();
await canvas.waitFor({ timeout: 60_000 });
console.log(
  "qemu worker constructed; waiting for guest to boot X + spice-vdagent and grab the clipboard…",
);
console.log(
  `(budget ${String(Math.round(BOOT_BUDGET_MS / 1000))}s; TCG-booting an Ubuntu+GTK userland is slow)`,
);

// Poll for the token to arrive via navigator.clipboard.writeText. Screenshot
// the console periodically so a failure leaves a visual trail of how far the
// guest got.
let got = null;
const deadline = Date.now() + BOOT_BUDGET_MS;
let shotN = 0;
while (Date.now() < deadline) {
  const writes = await page.evaluate(() => window.__clipWrites?.slice() ?? []);
  if (writes.some((w) => w.includes(TOKEN))) {
    got = writes.find((w) => w.includes(TOKEN));
    break;
  }
  if (writes.length) console.log(`  clipboard writes so far: ${JSON.stringify(writes)}`);
  if (++shotN % 6 === 0) {
    await canvas.screenshot({ path: `${SHOT_DIR}/qemu-clip-progress.png` }).catch(() => {});
    console.log(`  …still waiting (${String(Math.round((deadline - Date.now()) / 1000))}s left)`);
  }
  await page.waitForTimeout(5000);
}

await canvas.screenshot({ path: `${SHOT_DIR}/qemu-clipboard.png` }).catch(() => {});
if (!got) {
  const writes = await page.evaluate(() => window.__clipWrites?.slice() ?? []);
  fail(`guest→browser clipboard token never arrived (writes seen: ${JSON.stringify(writes)})`);
}
console.log(
  `OK: guest→browser clipboard delivered ${JSON.stringify(got)} to navigator.clipboard.writeText`,
);

await page.evaluate(async () => {
  try {
    await window.__handle?.destroy();
  } catch {}
  window.__qemuClipboardStage?.dispose();
});
await browser.close();
console.log("E2E PASS");
