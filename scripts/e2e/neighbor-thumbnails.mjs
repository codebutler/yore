// Two computers on YoreNet: one shares a folder, the other looks at it in
// Filer and sees small pictures made by the first, over real WebRTC with a
// relay of its own on this machine.
//
// Run after `python3 dev-server.py 8941`:
//   node scripts/e2e/neighbor-thumbnails.mjs 8941 [screenshot folder]

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";

/** @import { Page } from "playwright" */

const port = Number(process.argv[2] || "8941");
const shots = process.argv[3];
const relayPort = port + 1;
const relayUrl = `ws://127.0.0.1:${String(relayPort)}/`;
const base =
  `http://localhost:${String(port)}/?saver=0&welcome=0&mocknet=1` +
  `&netrelay=${encodeURIComponent(relayUrl)}`;
let failures = 0;

/** @param {string} label @param {boolean} ok @param {unknown} [detail] */
function check(label, ok, detail) {
  console.log(
    `${ok ? "✓" : "✗"} ${label}${detail === undefined ? "" : ` (${JSON.stringify(detail)})`}`,
  );
  if (!ok) failures++;
}

const relay = spawn(
  "bun",
  [path.join(import.meta.dirname, "local-nostr-relay.ts"), String(relayPort)],
  { stdio: ["ignore", "ignore", "inherit"] },
);
const browser = await chromium
  .launch({
    // Two pages on one machine find each other by address, not by an mDNS name.
    args: ["--no-sandbox", "--mute-audio", "--disable-features=WebRtcHideLocalIpsWithMdns"],
  })
  .catch((/** @type {unknown} */ error) => {
    relay.kill();
    throw error;
  });

/** @param {string} user */
async function boot(user) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    check(`${user} has no page error`, false, error.message);
  });
  await page.goto(`${base}&user=${user}`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => navigator.serviceWorker.controller, { timeout: 30_000 });
  await page.evaluate(() => import("/shell/main.ts"));
  await page.locator("#yore-taskbar").waitFor({ timeout: 30_000 });
  return page;
}

/** Waits for an answer that is true; says whether it came.
 * @param {() => Promise<boolean>} ask */
async function until(ask, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
    if (await ask()) return true;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return false;
}

/** Writes a picture of this size and look into the shared folder.
 * @param {Page} page @param {string} name @param {string} color */
const draw = (page, name, color) =>
  page.evaluate(
    async ({ name, color }) => {
      const canvas = new OffscreenCanvas(1600, 1000);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("no 2d context");
      // Noise, so the file is far larger than any picture of it.
      const noise = context.createImageData(1600, 1000);
      for (let at = 0; at < noise.data.length; at += 65_536)
        crypto.getRandomValues(noise.data.subarray(at, at + 65_536));
      context.putImageData(noise, 0, 0);
      context.fillStyle = color;
      context.fillRect(0, 0, 1600, 900);
      const { write } = await import("/sdk/system/files.ts");
      const blob = await canvas.convertToBlob({ type: "image/png" });
      await write(`/Home/Shared/${name}`, { type: "image", blob });
      return blob.size;
    },
    { name, color },
  );

/** What this computer asked its neighbor and how large the answers were.
 * @param {Page} page */
const traffic = (page) =>
  page.evaluate(async () => {
    const { getMessageLog } = await import("/sdk/system/yorenet.ts");
    const log = getMessageLog();
    const requests = log
      .filter((message) => message.direction === "tx" && message.action === "nfsReq")
      .map((message) => /** @type {{ kind: string, path: string }} */ (message.payload))
      .map(({ kind, path }) => `${kind} ${path}`);
    const answers = log
      .filter((message) => message.direction === "rx" && message.action === "nfsResp")
      .map((message) => message.size);
    return { requests, largest: Math.max(0, ...answers) };
  });

/** The pictures (not glyphs) that Filer shows, by the colour of their middle.
 * @param {Page} page */
const pictures = (page) =>
  page.evaluate(async () => {
    /** @type {string[]} */
    const drawn = [];
    /** @param {ParentNode} root */
    const visit = (root) => {
      for (const element of root.querySelectorAll("*")) {
        if (element.shadowRoot) visit(element.shadowRoot);
        const source =
          element instanceof HTMLImageElement
            ? element.src
            : element instanceof HTMLElement
              ? element.style.backgroundImage
              : "";
        const data = /data:image\/png[^")]*/.exec(source)?.[0];
        if (data) drawn.push(data);
      }
    };
    for (const window of document.querySelectorAll('.yore-window[app="filer"]')) visit(window);
    const colors = await Promise.all(
      drawn.map(async (data) => {
        const image = new Image();
        image.src = data;
        await image.decode();
        const { width, height } = image;
        const context = new OffscreenCanvas(width, height).getContext("2d");
        context?.drawImage(image, 0, 0);
        const [r = 0, g = 0, b = 0] =
          context?.getImageData(width >> 1, height >> 1, 1, 1).data ?? [];
        if (Math.min(r, g, b) > 200) return "white";
        return r > 200 ? "red" : g > 200 ? "green" : b > 200 ? "blue" : String([r, g, b]);
      }),
    );
    return colors.sort();
  });

try {
  const ann = await boot("Ann");
  const bob = await boot("Bob");
  const size = await draw(ann, "red.png", "#ff0000");
  await draw(ann, "blue.png", "#0000ff");
  await ann.evaluate(async () => {
    const { write } = await import("/sdk/system/files.ts");
    await write("/Home/Shared/Shopping", { type: "note", body: "Shopping\nMilk\nBread\nEggs" });
    await write("/Home/Secret", { type: "note", body: "not shared" });
  });
  for (const page of [ann, bob])
    await page.evaluate(async () => {
      const { ensureOnline } = await import("/sdk/system/yorenet.ts");
      await ensureOnline();
    });
  const annName = await ann.evaluate(async () => {
    const identity = await import("/sdk/system/neighbors/identity.ts");
    return (await identity.getIdentity()).hostname;
  });
  const met = await until(
    () =>
      bob.evaluate(async (name) => {
        const { getRoster } = await import("/sdk/system/neighbors/internal/lobby.ts");
        return getRoster().some((entry) => entry.hostname === name);
      }, annName),
    60,
  );
  check("the two find each other", met);

  const folder = `/Neighbors/${annName}/Shared`;
  const mounted = await bob.evaluate(async (host) => {
    const { netFS } = await import("/sdk/system/neighbors.ts");
    return [await netFS.connect(host), await netFS.mountVolume(host, "/Shared")];
  }, annName);
  check(
    "its shared folder mounts",
    mounted.every(({ ok }) => ok),
    mounted,
  );
  await bob.evaluate(async (folder) => {
    const { agentOpen } = await import("/scripts/e2e/agent-open.ts");
    await agentOpen({ file: folder });
  }, folder);
  const shown = await until(async () => (await pictures(bob)).join() === "blue,red,white");
  check("the pictures and the note's page show", shown, await pictures(bob));
  const first = await traffic(bob);
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await bob.screenshot({ path: path.join(shots, "neighbor-thumbnails.png") });
  }
  const asked = first.requests.filter((request) => request.startsWith("thumbnail ")).sort();
  check(
    "each file's picture is asked for once",
    asked.join() ===
      ["Shopping", "blue.png", "red.png"].map((name) => `thumbnail /Shared/${name}`).join(),
    asked,
  );
  check(
    "no picture is read whole for its icon",
    !first.requests.some((request) => /^read .*\.png$/.test(request)) &&
      first.largest < 100_000 &&
      size > 400_000,
    { largestAnswer: first.largest, file: size },
  );

  const refused = await bob.evaluate(async (name) => {
    const client = await import("/sdk/system/neighbors/internal/client.ts");
    const { getRoster } = await import("/sdk/system/neighbors/internal/lobby.ts");
    const peer = getRoster().find((entry) => entry.hostname === name);
    if (!peer) return "no peer";
    const ask = { type: "note", px: 64, signal: new AbortController().signal };
    return client.thumbnail(peer.pubkey, "/Secret", ask).then(
      () => "answered",
      (/** @type {unknown} */ error) => /** @type {{ code?: string }} */ (error).code,
    );
  }, annName);
  check("a file that is not shared has no picture", refused === "ENOENT", refused);

  await draw(ann, "red.png", "#00ff00");
  const changed = await until(async () => (await pictures(bob)).includes("green"));
  check("a changed file shows its new picture", changed, await pictures(bob));
  const second = (await traffic(bob)).requests.filter((request) =>
    request.startsWith("thumbnail "),
  );
  check(
    "a changed file is asked for again, the others are not",
    second.filter((request) => request.endsWith("/red.png")).length === 2 &&
      second.filter((request) => request.endsWith("/blue.png")).length === 1,
    second,
  );
  if (shots) await bob.screenshot({ path: path.join(shots, "neighbor-thumbnails-changed.png") });
} catch (error) {
  check("the scenario ran to its end", false, error instanceof Error ? error.message : error);
} finally {
  await browser.close();
  relay.kill();
}
console.log(failures ? `${String(failures)} failed` : "all passed");
process.exit(failures ? 1 : 0);
