import { chromium } from "playwright";
import { readFile, mkdir, readdir, copyFile, writeFile } from "node:fs/promises";

const BASE = "http://localhost:8000";
const DEMO = "/workspace/vendor/wine-demos/comic-chat";
const SHOTS = "/opt/cursor/artifacts";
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
const interesting = [];
page.on("console", (m) => {
  const t = m.text();
  if (
    /ChatRoomList|inject JOIN|filled \d+|soft-hold|wine-blt|wine-clipbox|wine-dptolp|ExitProcess|PageView|LOG_I32|buzz-irc|PRIVMSG|wine-sock|fanout|Appears as/i.test(
      t,
    )
  ) {
    console.log("[c]", t.slice(0, 300));
    interesting.push(t.slice(0, 240));
  }
});

await page.goto(BASE + "/?user=ComicLive98&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker?.controller);
await page.evaluate(() => {
  localStorage.setItem("cb.wine.decorations", "managed");
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.tips.disabled", "1");
  localStorage.setItem("cb.buzz.ircDebug", "1");
  localStorage.setItem("cb.wine.sockDebug", "1");
  localStorage.setItem(
    "reg:HKCU\\Software\\Microsoft\\Microsoft Comic Chat",
    JSON.stringify({
      values: {
        IRCServer: { type: 1, data: "10.0.2.1" },
        IRCPort: { type: 4, data: 6667 },
        IRCChannel: { type: 1, data: "#lobby" },
        Name: { type: 1, data: "ComicGuest" },
        RealName: { type: 1, data: "Comic Guest" },
        // Must match ComicArt/Avatars/<name>.avb
        Character: { type: 1, data: "tux" },
        ShowComicView: { type: 4, data: 1 },
        ComicsData: { type: 4, data: 1 },
      },
    }),
  );
});
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker?.controller);
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  for (const id of ["stickies", "tips"])
    try {
      reg.killApp(id);
    } catch {}
  const vnet = await import("/js/vnet/index.ts");
  if (!vnet.isEnabled()) await vnet.enable();
  (await import("/js/buzz/proxy/index.ts")).ensureGatewayBuzzListen();
});
await page.evaluate(async () => {
  const vnet = await import("/js/vnet/index.ts");
  const sock = await vnet.hostConnect("10.0.2.1", 6667);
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
  async function ensure(p) {
    let cur = "";
    for (const part of p.split("/").filter(Boolean)) {
      cur += "/" + part;
      if (cur === "/Home") continue;
      try {
        await vfs.mkdir(cur);
      } catch {}
    }
  }
  await ensure(root);
  for (const f of files) {
    const dest = root + "/" + f.rel;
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
  await (await (await import("/js/app-registry.ts")).loadAppModule("wine")).openExe(
    "/Home/Programs/ComicChat/chat.exe",
  );
});

const cdp = await page.context().newCDPSession(page);
const snap = async (name) => {
  const s = await cdp.send("Page.captureScreenshot", { format: "png" });
  await writeFile(`${SHOTS}/${name}`, Buffer.from(s.data, "base64"));
};
const snapMain = async (name) => {
  const box = await page
    .locator('.tk-window[app="wine"]')
    .filter({ hasText: /Microsoft Comic Chat|chat\.exe/i })
    .first()
    .boundingBox()
    .catch(() => null);
  if (!box || box.width < 100) {
    await snap(name);
    return null;
  }
  try {
    const s = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: box.x, y: box.y, width: box.width, height: box.height, scale: 1 } });
    await writeFile(`${SHOTS}/${name}`, Buffer.from(s.data, "base64"));
  } catch (e) {
    console.log("snapMain cdp fail", e && e.message);
    await snap(name);
  }
  return box;
};

const has = (re) => interesting.some((t) => re.test(t));

// Wait until room fill + ComicGuest has JOINed #lobby (not HostBot's earlier JOIN)
let joined = false;
for (let i = 0; i < 200; i++) {
  await page.waitForTimeout(150);
  await page.evaluate(async () => {
    const reg = await import("/js/app-registry.ts");
    for (const id of ["stickies", "tips"])
      try {
        reg.killApp(id);
      } catch {}
  });
  if (has(/filled \d+/i) && has(/inject JOIN #lobby|wine-sock.*JOIN #lobby/i)) {
    joined = true;
    break;
  }
}

if (joined) {
  // Channel membership is live — now HostBot traffic creates panels.
  await page.waitForTimeout(800);
  await page.evaluate(() => {
    globalThis.__hostBot?.send("PRIVMSG #lobby :hello ComicGuest — chat lives!\r\n");
    globalThis.__hostBot?.send("PRIVMSG #lobby :Anyone for a panel?\r\n");
  });
  // Wait through host re-paint timers (t1=4.5s from fill ≈ already due; t2=8s, t3=12s)
  for (let w = 0; w < 100; w++) {
    await page.waitForTimeout(200);
    if (has(/wine-blt.*mode.?6/i) && has(/PageView paint after join.*t2/i)) break;
    if (has(/PageView paint after join.*t3/i)) break;
  }
  await page.evaluate(() => {
    globalThis.__hostBot?.send("PRIVMSG #lobby :third panel — smile!\r\n");
  });
  await page.waitForTimeout(3000);
}

await page.evaluate(async () => {
  const reg = await import("/js/app-registry.ts");
  for (const w of reg.appWindows("wine") || []) {
    w.classList?.remove("minimized");
    w.style.display = "";
    w.style.visibility = "visible";
    w.focus?.();
  }
});
await page.waitForTimeout(400);
await snap("cc-live98-desktop.png");
await copyFile(`${SHOTS}/cc-live98-desktop.png`, "/workspace/blog/assets/comic-chat-wine/desktop.png");
await copyFile(`${SHOTS}/cc-live98-desktop.png`, `${SHOTS}/comic-chat-irc-working.png`);
const box = await snapMain("cc-live98-window.png");
if (box) {
  await copyFile(`${SHOTS}/cc-live98-window.png`, "/workspace/blog/assets/comic-chat-wine/window.png");
}
console.log("ROOM SHOT", { joined, box });

const blt6 = has(/wine-blt.*mode.?6/i);
const clip = has(/wine-dptolp|wine-clipbox/i);
const unimp = interesting.filter((t) => /UNIMPLEMENTED|crash_unimplemented/i.test(t));
console.log(
  "markers",
  JSON.stringify({
    joined,
    blt6,
    clip,
    unimp: unimp.slice(0, 5),
    filled: has(/filled \d+/i),
    paints: interesting.filter((t) => /PageView paint after join/i.test(t)),
  }),
);
await writeFile(`${SHOTS}/cc-live98-interesting.json`, JSON.stringify(interesting, null, 2));
await browser.close();
console.log("done");
