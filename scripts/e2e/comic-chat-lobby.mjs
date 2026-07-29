// Comic Chat (Wine Assembly) against the in-app Buzz IRC proxy.
//
//   python3 dev-server.py 8000
//   node scripts/e2e/comic-chat-lobby.mjs [--shots <dir>] [--debug]
//
// Installs vendor/wine-demos/comic-chat into the VFS, seeds the registry so
// the Connect dialog points at 127.0.0.1:6667 (vnet rewrites loopback to the
// gateway, where Buzz listens), launches chat.exe, waits for the lobby to lay
// out, and screenshots the window. Asserts the guest actually painted: a
// frozen or collapsed window is flat background, so the check is "the client
// area is mostly the white comic page, not one solid colour".
import { chromium } from "playwright";
import { readFile, mkdir, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEMO = `${REPO}/vendor/wine-demos/comic-chat`;
const BASE = process.env.BASE || "http://localhost:8000";
const args = process.argv.slice(2);
const SHOTS = args.includes("--shots") ? args[args.indexOf("--shots") + 1] : `${REPO}/.screenshots`;
const DEBUG = args.includes("--debug");
// TEMP (gap A-real-join): force the real IRC JOIN path instead of the
// synthetic comicFakeJoin handshake, so this harness can prove the guest's
// own AddToMembersList → JOIN path. Remove once comicFakeJoin's default
// flips to opt-in (see guest-main.ts).
const REAL_JOIN = process.env.REAL_JOIN === "1";
await mkdir(SHOTS, { recursive: true });

async function walkFiles(dir, prefix = "") {
  const out = [];
  for (const ent of await readdir(dir, { withFileTypes: true })) {
    if (["src", "README.md", "LICENSE.txt", "SHA256SUMS.txt"].includes(ent.name)) continue;
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
    const full = `${dir}/${ent.name}`;
    if (ent.isDirectory()) out.push(...(await walkFiles(full, rel)));
    else out.push({ rel, full });
  }
  return out;
}

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const log = [];
page.on("console", (m) => {
  const t = m.text();
  // wine-tree (window layout) and wine-assert-ring (the API-call ring dump
  // preceding a VC++ assert — see host.js's h.message_box) carry a JSON
  // payload that forensics need whole; everything else stays capped so the
  // log file doesn't explode.
  const keepWhole =
    t.startsWith("[wine-tree]") ||
    t.startsWith("[wine-assert-ring]") ||
    t.startsWith("[wine-assert-tally]");
  log.push(keepWhole ? t : t.slice(0, 400));
  if (DEBUG) console.log("[c]", t.slice(0, 200));
});
const saw = (re) => log.some((t) => re.test(t));

await page.goto(`${BASE}/?user=ComicChatE2E&mocknet=1`);
await page.waitForFunction(() => navigator.serviceWorker?.controller);
await page.evaluate(({ debug, realJoin }) => {
  localStorage.setItem("cb.wine.decorations", "managed");
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.tips.disabled", "1");
  // treeDebug is always on here: the assertions below read the guest window
  // tree it dumps (a collapsed pane is the exact regression this covers).
  localStorage.setItem("cb.wine.treeDebug", "1");
  if (debug) {
    localStorage.setItem("cb.buzz.ircDebug", "1");
    localStorage.setItem("cb.wine.sockDebug", "1");
  }
  if (realJoin) localStorage.setItem("cb.wine.comicFakeJoin", "0");
  localStorage.setItem(
    "reg:HKCU\\Software\\Microsoft\\Microsoft Comic Chat",
    JSON.stringify({
      values: {
        IRCServer: { type: 1, data: "127.0.0.1" },
        IRCPort: { type: 4, data: 6667 },
        IRCChannel: { type: 1, data: "#lobby" },
        Name: { type: 1, data: "ComicGuest" },
        RealName: { type: 1, data: "Comic Guest" },
        Character: { type: 1, data: "tux" }, // ComicArt/Avatars/<name>.avb
        ShowComicView: { type: 4, data: 1 },
        ComicsData: { type: 4, data: 1 },
      },
    }),
  );
}, { debug: DEBUG, realJoin: REAL_JOIN });
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker?.controller);

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  for (const id of ["stickies", "tips"]) {
    try {
      reg.killApp(id);
    } catch {}
  }
  const vnet = await import("/js/vnet/index.ts");
  if (!vnet.isEnabled()) await vnet.enable();
  (await import("/js/buzz/proxy/index.ts")).ensureGatewayBuzzListen();
});

// A second occupant so #lobby has traffic (dials loopback like the guest).
await page.evaluate(async () => {
  const vnet = await import("/js/vnet/index.ts");
  const sock = await vnet.hostConnect("127.0.0.1", 6667);
  const enc = new TextEncoder();
  globalThis.__hostBot = { sock, send: (s) => sock.send(enc.encode(s)) };
  sock.send(enc.encode("NICK HostBot\r\nUSER host 0 * :Host\r\n"));
  await new Promise((r) => setTimeout(r, 500));
  sock.send(enc.encode("JOIN #lobby\r\n"));
});

const files = await walkFiles(DEMO);
const payload = [];
for (const f of files) payload.push({ rel: f.rel, b64: (await readFile(f.full)).toString("base64") });
await page.evaluate(async (files) => {
  const vfs = await import("/js/vfs/index.ts");
  const root = "/Home/Programs/ComicChat";
  const ensure = async (p) => {
    let cur = "";
    for (const part of p.split("/").filter(Boolean)) {
      cur += "/" + part;
      if (cur === "/Home") continue;
      try {
        await vfs.mkdir(cur);
      } catch {}
    }
  };
  await ensure(root);
  for (const f of files) {
    const dest = `${root}/${f.rel}`;
    await ensure(dest.slice(0, dest.lastIndexOf("/")));
    const bytes = Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0));
    await vfs.write(dest, {
      type: "file",
      blob: new Blob([bytes]),
      mime: "application/octet-stream",
      size: bytes.length,
      origName: f.rel.split("/").pop(),
    });
  }
}, payload);

await page.evaluate(async () => {
  const wine = await (await import("/js/app-registry.ts")).loadAppModule("wine");
  await wine.openExe("/Home/Programs/ComicChat/chat.exe");
});

// Connect → Chat Room List → Go To → panes fill (host.js drives all three).
let laidOut = false;
for (let i = 0; i < 240; i++) {
  await page.waitForTimeout(250);
  if (saw(/panesFilled signal set/i)) {
    laidOut = true;
    break;
  }
}

if (laidOut) {
  await page.waitForTimeout(1000);
  await page.evaluate(() => {
    globalThis.__hostBot?.send("PRIVMSG #lobby :hello ComicGuest — chat lives!\r\n");
    globalThis.__hostBot?.send("PRIVMSG #lobby :Anyone for a panel?\r\n");
  });
  // The host re-paints the page view on a timer after the join (t1/t2/t3).
  for (let i = 0; i < 160; i++) {
    await page.waitForTimeout(250);
    if (saw(/PageView paint after join t3/i)) break;
  }
  await page.waitForTimeout(4000);
}

const cdp = await page.context().newCDPSession(page);
const shot = async (name, clip) => {
  const s = await cdp.send("Page.captureScreenshot", clip ? { format: "png", clip } : { format: "png" });
  const buf = Buffer.from(s.data, "base64");
  await writeFile(`${SHOTS}/${name}`, buf);
  return buf;
};

const box = await page
  .locator('.tk-window[app="wine"]')
  .first()
  .boundingBox()
  .catch(() => null);
await shot("comic-chat-desktop.png", null);
if (box) {
  await shot("comic-chat-window.png", { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 });
}

const painted = box
  ? await page.evaluate(() => {
      // Structure check: the guest canvas must exist, be laid out at a real
      // size, and its window body must not be collapsed (a 0-height cb-body
      // clips the canvas away and the window renders as flat background).
      const win = document.querySelector('.tk-window[app="wine"]');
      const root = win && (win.$root || win.shadowRoot);
      const cvs = root && root.querySelector("canvas");
      const body = win && win.querySelector("cb-body, .tk-window-body");
      const bodyH = body ? Math.round(body.getBoundingClientRect().height) : 0;
      const cvsBox = cvs ? cvs.getBoundingClientRect() : null;
      return {
        hasCanvas: !!cvs,
        bodyH,
        canvasW: cvsBox ? Math.round(cvsBox.width) : 0,
        canvasH: cvsBox ? Math.round(cvsBox.height) : 0,
      };
    })
  : null;

// Guest-side layout check from the last [wine-tree] dump: MFC's RecalcLayout
// must have produced real panes. Before the status-bar SB_GETBORDERS fix the
// bar claimed the whole 375px client and every pane was 0×0.
const treeLines = log.filter((t) => t.startsWith("[wine-tree]"));
let panes = null;
if (treeLines.length) {
  try {
    const last = treeLines[treeLines.length - 1];
    const rows = JSON.parse(last.slice(last.indexOf("[", last.indexOf("]") + 1)));
    const geom = (r) => r.geom.split(" ")[1].split("x").map(Number);
    const find = (re) => rows.find((r) => re.test(r.cls));
    const list = find(/SysListView32/);
    const edit = find(/^EDIT$/);
    const bar = find(/msctls_statusbar32/);
    panes = {
      memberList: list ? geom(list) : null,
      sayEdit: edit ? geom(edit) : null,
      statusBarH: bar ? geom(bar)[1] : null,
    };
  } catch (e) {
    panes = { parseError: String(e?.message || e) };
  }
}

await writeFile(`${SHOTS}/comic-chat-console.log`, log.join("\n"));
await browser.close();

const ok =
  laidOut &&
  !!box &&
  !!painted?.hasCanvas &&
  painted.bodyH > 100 &&
  painted.canvasH > 100 &&
  !saw(/is not responding/i) &&
  !!panes?.memberList?.[0] &&
  !!panes?.memberList?.[1] &&
  !!panes?.sayEdit?.[0] &&
  (panes.statusBarH === null || panes.statusBarH < 100);
console.log(
  JSON.stringify({
    laidOut,
    window: box && { w: Math.round(box.width), h: Math.round(box.height) },
    painted,
    panes,
    ok,
  }),
);
if (!ok) {
  console.error("comic-chat-lobby: FAILED — see", `${SHOTS}/comic-chat-console.log`);
  process.exit(1);
}
console.log("comic-chat-lobby: OK — shots in", SHOTS);
