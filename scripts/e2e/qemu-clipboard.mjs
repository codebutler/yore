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
  const { qemuBackend } = await import("/js/apps/machines/backends/qemu.ts");
  const base = qemuBackend.catalog().find((p) => p.id === "qemu-linux-x86_64");
  // Clone the profile and swap in the clipboard rootfs + an init that starts
  // the SPICE agents. Everything else (the vdagent chardev, absPointer, memory)
  // carries over untouched.
  const profile = structuredClone(base);
  const c = profile.config;
  c.pack = [...c.pack, "rootfs-clip.bin"];
  c.args = c.args.map((a) => {
    if (a === "file=/pack/rootfs.bin" || a === "if=virtio,format=raw,file=/pack/rootfs.bin")
      return a.replace("rootfs.bin", "rootfs-clip.bin");
    if (a === "root=/dev/vda rootwait rw")
      return "root=/dev/vda rootwait rw init=/init console=tty0";
    return a;
  });
  // The guest doesn't run qemu-ga; don't let the host wait on it.
  c.guestAgent = false;

  const container = document.createElement("div");
  container.style.cssText = "position:fixed;left:0;top:0;width:720px;height:480px;z-index:99999;";
  document.body.appendChild(container);

  // Capture every guest→browser clipboard delivery.
  window.__clipWrites = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      readText: async () => "",
      writeText: async (t) => {
        window.__clipWrites.push(String(t));
      },
    },
  });

  // `boot()` takes a `Host` handle, not a raw element (#627 Cut 1) — this
  // script stands in for the toolkit, which is the legitimate minter, so it
  // mints one the same way `Widget.hostEl()` does. Passing the bare div used
  // to work only because the old seam took `unknown` and wrapped anything.
  const { wrapEl, asHost } = await import("/sdk/platform/dom.ts");
  window.__handle = await qemuBackend.boot(asHost(wrapEl(container)), profile, null, () => {});
  window.__container = container;
  window.__canvas = container.querySelector("canvas");
});

const canvas = page.locator("canvas").last();
await canvas.waitFor({ timeout: 60_000 });
console.log(
  "qemu worker constructed; waiting for guest to boot X + spice-vdagent and grab the clipboard…",
);
console.log(
  `(budget ${Math.round(BOOT_BUDGET_MS / 1000)}s; TCG-booting an Ubuntu+GTK userland is slow)`,
);

// Poll for the token to arrive via navigator.clipboard.writeText. Screenshot
// the console periodically so a failure leaves a visual trail of how far the
// guest got.
let got = null;
const deadline = Date.now() + BOOT_BUDGET_MS;
let shotN = 0;
while (Date.now() < deadline) {
  const writes = await page.evaluate(() => window.__clipWrites.slice());
  if (writes.some((w) => w.includes(TOKEN))) {
    got = writes.find((w) => w.includes(TOKEN));
    break;
  }
  if (writes.length) console.log(`  clipboard writes so far: ${JSON.stringify(writes)}`);
  if (++shotN % 6 === 0) {
    await canvas.screenshot({ path: `${SHOT_DIR}/qemu-clip-progress.png` }).catch(() => {});
    console.log(`  …still waiting (${Math.round((deadline - Date.now()) / 1000)}s left)`);
  }
  await page.waitForTimeout(5000);
}

await canvas.screenshot({ path: `${SHOT_DIR}/qemu-clipboard.png` }).catch(() => {});
if (!got) {
  const writes = await page.evaluate(() => window.__clipWrites.slice());
  fail(`guest→browser clipboard token never arrived (writes seen: ${JSON.stringify(writes)})`);
}
console.log(
  `OK: guest→browser clipboard delivered ${JSON.stringify(got)} to navigator.clipboard.writeText`,
);

await page.evaluate(async () => {
  try {
    await window.__handle?.destroy();
  } catch {}
  window.__container?.remove();
});
await browser.close();
console.log("E2E PASS");
