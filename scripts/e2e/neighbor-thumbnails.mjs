// Two computers on YoreNet: one shares a folder, the other looks at it in
// Filer and sees small pictures made by the first, over real WebRTC with a
// relay of its own on this machine.
//
// `mocknet=1` alone does not keep a page off the real YoreNet: it skips the
// connection probes and still joins the public relays. `netrelay` names this
// script's relay instead, and is given from the first page load on, so no
// page of this script meets anyone but the other one.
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

  const thumbnail = (/** @type {string} */ path, /** @type {string} */ type) =>
    bob.evaluate(
      async ({ name, path, type }) => {
        const client = await import("/sdk/system/neighbors/internal/client.ts");
        const { getRoster } = await import("/sdk/system/neighbors/internal/lobby.ts");
        const peer = getRoster().find((entry) => entry.hostname === name);
        if (!peer) return "no peer";
        const ask = { type, px: 64, signal: new AbortController().signal };
        return client.thumbnail(peer.pubkey, path, ask).then(
          (picture) => (picture ? "a picture" : "none"),
          (/** @type {unknown} */ error) => /** @type {{ code?: string }} */ (error).code,
        );
      },
      { name: annName, path, type },
    );
  const refused = await thumbnail("/Secret", "note");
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

  // The pointer over a neighbor's file makes nothing ready to leave Yore, so
  // nothing is asked for; a drag inside Yore still brings the file here.
  const asks = async () => (await traffic(bob)).requests.length;
  const quiet = await asks();
  const tile = bob.getByText("blue.png", { exact: true }).first();
  await tile.hover();
  await bob.getByText("Shopping", { exact: true }).first().hover();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  check("the pointer over a file asks for nothing", (await asks()) === quiet, [
    quiet,
    await asks(),
  ]);
  await tile.hover();
  await bob.mouse.down();
  await bob.mouse.move(700, 640, { steps: 8 }); // the bare desktop, under the window
  await bob.mouse.up();
  const copied = await until(() =>
    bob.evaluate(async () => {
      const { stat } = await import("/sdk/system/files.ts");
      return (await stat("/Home/Desktop/blue.png")) !== null;
    }),
  );
  check("a drag inside Yore copies it here", copied);

  // A picture small enough for one answer opens with its own bytes.
  const small = await ann.evaluate(async () => {
    const { write } = await import("/sdk/system/files.ts");
    const canvas = new OffscreenCanvas(40, 30);
    canvas.getContext("2d")?.fillRect(0, 0, 40, 30);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    await write("/Home/Shared/small.png", { type: "image", blob });
    return blob.size;
  });
  const opened = await bob.evaluate(async (path) => {
    const { readBlob } = await import("/sdk/system/files.ts");
    const blob = await readBlob(path);
    const { width, height } = await createImageBitmap(blob);
    return [blob.size, width, height];
  }, `${folder}/small.png`);
  check("a neighbor's picture opens", opened.join() === [small, 40, 30].join(), opened);

  /** @param {string} name @param {string} url */
  const share = (name, url) =>
    ann.evaluate(
      async ({ name, url }) => {
        const { write } = await import("/sdk/system/files.ts");
        const blob = await (await fetch(url)).blob();
        await write(`/Home/Shared/${name}`, { type: "file", blob });
      },
      { name, url },
    );
  // Words kept as bytes arrive as words, and looking a file up fetches nothing.
  await ann.evaluate(async () => {
    const { write } = await import("/sdk/system/files.ts");
    await write("/Home/Shared/words.txt", { type: "txt", blob: new Blob(["Milk é"]) });
  });
  const words = await bob.evaluate(async (path) => {
    const { read, readText, stat } = await import("/sdk/system/files.ts");
    const { getMessageLog } = await import("/sdk/system/yorenet.ts");
    const reads = () =>
      getMessageLog().filter(
        (message) =>
          message.direction === "tx" &&
          /** @type {{ kind?: string }} */ (message.payload).kind === "read",
      ).length;
    const before = reads();
    const size = (await stat(path))?.size;
    const fetched = reads() - before;
    return { size, fetched, body: (await read(path)).body, text: await readText(path) };
  }, `${folder}/words.txt`);
  check("looking a file up fetches nothing", words.size === 7 && words.fetched === 0, words);
  check("a text file is its words", words.body === "Milk é" && words.text === "Milk é", words);

  // A page of theirs is served to Surf, and Preview says how a note begins.
  await ann.evaluate(async () => {
    const { write } = await import("/sdk/system/files.ts");
    const body = "<!doctype html><p>Ann's page";
    await write("/Home/Shared/hers.html", { type: "webpage", body });
  });
  const page = await bob.evaluate(async (path) => {
    const { serveLocalFileRequest } = await import("/sdk/system/web/internal/local-gateway.ts");
    const { status, body } = await serveLocalFileRequest({
      path,
      method: "GET",
      host: "local.lan",
    });
    return [status, body];
  }, `${folder}/hers.html`);
  check("a neighbor's page is served", page.join() === "200,<!doctype html><p>Ann's page", page);
  await bob.getByText("Shopping", { exact: true }).first().click();
  const begins = bob.getByText(/Shopping\s+Milk\s+Bread/).first();
  const previewed = await until(() => begins.isVisible(), 10);
  check("Preview says how a neighbor's note begins", previewed);
  if (shots) await bob.screenshot({ path: path.join(shots, "neighbor-thumbnails-preview.png") });

  // Copied here, both are what they were there.
  await share("reading.pdf", "/documents/welcome.pdf");
  const brought = await bob.evaluate(async (folder) => {
    const { copy, readBlob } = await import("/sdk/system/files.ts");
    const out = [];
    for (const name of ["words.txt", "reading.pdf"]) {
      await copy(`${folder}/${name}`, `/Home/${name}`);
      const blob = await readBlob(`/Home/${name}`);
      out.push(blob.size, blob.type, (await blob.text()).slice(0, 7));
    }
    return out;
  }, folder);
  const there = await ann.evaluate(async () => {
    const { readBlob } = await import("/sdk/system/files.ts");
    return (await readBlob("/Home/Shared/reading.pdf")).size;
  });
  check(
    "a text and a PDF copied here are whole",
    brought[0] === 7 &&
      brought[2] === "Milk é" &&
      brought[3] === there &&
      brought[4] === "application/pdf" &&
      brought[5] === "%PDF-1.",
    [brought, there],
  );

  // A large file is taken only from somebody on the Buddy List, whose key is
  // proven on this connection.
  const stranger = await bob.evaluate(async (folder) => {
    const { copy, stat, write } = await import("/sdk/system/files.ts");
    await write("/Home/over.bin", { type: "file", blob: new Blob([new Uint8Array(1_100_000)]) });
    const why = await copy("/Home/over.bin", `${folder}/over.bin`).then(
      () => "",
      (/** @type {unknown} */ error) => /** @type {{ code?: string }} */ (error).code,
    );
    return { why, there: await stat(`${folder}/over.bin`) };
  }, folder);
  check(
    "a large file from somebody who is not known is refused",
    stranger.why === "EFBIG" && stranger.there === null,
    stranger,
  );
  const bobsKey = await bob.evaluate(async () => {
    const { getIdentity } = await import("/sdk/system/neighbors/identity.ts");
    return (await getIdentity()).pubkey;
  });
  await ann.evaluate(async (key) => {
    const { programDatabase } = await import("/sdk/system/database.ts");
    const buddy = { screenName: "Bob", addedTs: Date.now(), notes: "", blocked: false };
    await programDatabase("chat").put("buddies", key, buddy);
  }, bobsKey);

  // A large file goes there and comes back in pieces, a picture too.
  const pieces = await bob.evaluate(async (folder) => {
    const { copy, openWrite, readBlob, write } = await import("/sdk/system/files.ts");
    const bytes = new Uint8Array(8_000_003);
    for (let at = 0; at < bytes.length; at += 65_536)
      crypto.getRandomValues(bytes.subarray(at, at + 65_536));
    /** @param {Blob} blob */
    const sum = async (blob) => {
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      return [...new Uint8Array(digest)].join();
    };
    const file = new Blob([bytes]);
    await write("/Home/large.bin", { type: "file", blob: file });
    const made = await copy("/Home/large.bin", `${folder}/large.bin`);
    await copy(`${folder}/large.bin`, "/Home/large-again.bin");
    const canvas = new OffscreenCanvas(1000, 1000);
    const context = canvas.getContext("2d");
    context?.putImageData(new ImageData(new Uint8ClampedArray(bytes.slice(0, 4e6)), 1000), 0, 0);
    const picture = await canvas.convertToBlob({ type: "image/png" });
    await write("/Home/noise.png", { type: "image", blob: picture });
    await copy("/Home/noise.png", `${folder}/noise.png`);
    const grows = await openWrite(`${folder}/grows.bin`);
    for (let at = 0; at < 3e6; at += 1e6) await grows.write(bytes.subarray(at, at + 1e6));
    await grows.close();
    const taken = await openWrite(`${folder}/large.bin`).then(
      () => "written over",
      (/** @type {unknown} */ error) => /** @type {{ code?: string }} */ (error).code,
    );
    return {
      size: made.size,
      taken,
      picture: picture.size,
      back: (await sum(file)) === (await sum(await readBlob("/Home/large-again.bin"))),
      sums: [await sum(file), await sum(picture), await sum(new Blob([bytes.subarray(0, 3e6)]))],
    };
  }, folder);
  const arrived = await ann.evaluate(async () => {
    const { list, readBlob } = await import("/sdk/system/files.ts");
    const sums = [];
    for (const name of ["large.bin", "noise.png", "grows.bin"]) {
      const bytes = await (await readBlob(`/Home/Shared/${name}`)).arrayBuffer();
      sums.push([...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].join());
    }
    return { sums, names: (await list("/Home/Shared")).map((entry) => entry.name) };
  });
  check(
    "a large file comes back as it went",
    pieces.back && pieces.size === 8_000_003,
    pieces.size,
  );
  check(
    "a large file, a large picture and a growing file arrive whole",
    arrived.sums.join(";") === pieces.sums.join(";") && pieces.picture > 1_000_000,
    arrived.names,
  );
  check("a file of theirs is not written over", pieces.taken === "EEXIST", pieces.taken);
  if (shots) await bob.screenshot({ path: path.join(shots, "neighbor-pieces.png") });

  // A movie has a frame of it; a playlist named as one is never played.
  let playlistAsked = 0;
  ann.on("request", (request) => {
    if (request.url().includes("listed-in-a-playlist")) playlistAsked++;
  });
  await ann.evaluate(async () => {
    const { write } = await import("/sdk/system/files.ts");
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 200;
    const context = canvas.getContext("2d");
    const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: "video/webm" });
    /** @type {Blob[]} */
    const parts = [];
    recorder.ondataavailable = (event) => parts.push(event.data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    for (let frame = 0; context && frame < 45; frame++) {
      context.fillStyle = frame % 2 ? "#ff0000" : "#ee0000";
      context.fillRect(0, 0, 320, 200);
      await new Promise((resolve) => setTimeout(resolve, 33));
    }
    recorder.stop();
    await stopped;
    await write("/Home/Shared/clip.webm", { type: "movie", blob: new Blob(parts) });
    const listed = `${location.origin}/listed-in-a-playlist.ts`;
    const playlist = `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\n${listed}\n#EXT-X-ENDLIST\n`;
    const type = "application/vnd.apple.mpegurl";
    await write("/Home/Shared/list.mp4", { type: "movie", blob: new Blob([playlist], { type }) });
  });
  const clip = await thumbnail("/Shared/clip.webm", "movie");
  check("a movie shows a frame of it", clip === "a picture", clip);
  const list = await thumbnail("/Shared/list.mp4", "movie");
  check("a playlist is not played", list === "none" && !playlistAsked, { list, playlistAsked });

  // A PDF that never finishes drawing, while Ann reads another one.
  await ann.evaluate(async () => {
    const { agentOpen } = await import("/scripts/e2e/agent-open.ts");
    await agentOpen({ file: "/Home/Shared/reading.pdf" });
  });
  /** How wide Ann's Viewer drew its page: a page canvas is replaced only by
   *  one the PDF engine has just drawn. */
  const pageWidth = () =>
    ann.evaluate(() => {
      let widest = 0;
      const visit = (/** @type {ParentNode} */ root) => {
        for (const element of root.querySelectorAll("*")) {
          if (element.shadowRoot) visit(element.shadowRoot);
          if (element instanceof HTMLCanvasElement) widest = Math.max(widest, element.width);
        }
      };
      for (const window of document.querySelectorAll('.yore-window[app="viewer"]')) visit(window);
      return widest;
    });
  check("Ann reads a document", await until(async () => (await pageWidth()) > 400));
  const cover = await thumbnail("/Shared/reading.pdf", "file");
  check("a PDF shows its first page", cover === "a picture", cover);

  await share("never-ends.pdf", "/test-fixtures/pdf/never-ends.pdf");
  const asking = Date.now();
  const none = await thumbnail("/Shared/never-ends.pdf", "file");
  const took = Date.now() - asking;
  check("a page that never ends is given up", none === "none" && took > 5000, { none, took });
  const again = Date.now();
  const still = await thumbnail("/Shared/never-ends.pdf", "file");
  check("and not drawn again", still === "none" && Date.now() - again < 5000, still);
  await share("after.pdf", "/documents/welcome.pdf");
  const next = await thumbnail("/Shared/after.pdf", "file");
  check("the next PDF has its picture", next === "a picture", next);
  const width = await pageWidth();
  await ann.evaluate(async () => {
    const { appWindows } = await import("/sdk/system/apps.ts");
    appWindows("viewer")[0]?.command("viewer.zoom-in")?.run();
  });
  const wider = await until(async () => (await pageWidth()) > width);
  check("Ann's document is still open, and is drawn anew", wider, [width, await pageWidth()]);
  if (shots) await ann.screenshot({ path: path.join(shots, "neighbor-thumbnails-reading.png") });
} catch (error) {
  check("the scenario ran to its end", false, error instanceof Error ? error.message : error);
} finally {
  await browser.close();
  relay.kill();
}
console.log(failures ? `${String(failures)} failed` : "all passed");
process.exit(failures ? 1 : 0);
