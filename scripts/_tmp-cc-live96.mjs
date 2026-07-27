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
  if (/ChatRoomList|inject JOIN|filled \d+|soft-hold|wine-blt|wine-clipbox|wine-dptolp|BeginPath|UNIMPLEMENTED|ExitProcess|PageView|re-paint|seeded|LOG_I32|E217|CreateDIB|\[fs\]|FindFirst|\.avb|avatar|buzz-irc|PRIVMSG/i.test(t)) {
    console.log("[c]", t.slice(0, 300));
    interesting.push(t.slice(0, 240));
  }
});

await page.goto(BASE + "/?user=ComicLive96&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker?.controller);
await page.evaluate(() => {
  localStorage.setItem("cb.wine.decorations", "managed");
  localStorage.setItem("cb.boot.mobileWarningDismissed", "1");
  localStorage.setItem("cb.tips.disabled", "1");
  localStorage.setItem("cb.buzz.ircDebug", "1");
  localStorage.setItem("cb.wine.sockDebug", "1");
  localStorage.setItem("cb.wine.fsDebug", "1");
  localStorage.setItem(
    "reg:HKCU\\Software\\Microsoft\\Microsoft Comic Chat",
    JSON.stringify({
      values: {
        IRCServer: { type: 1, data: "10.0.2.1" },
        IRCPort: { type: 4, data: 6667 },
        IRCChannel: { type: 1, data: "#lobby" },
        Name: { type: 1, data: "ComicGuest" },
        RealName: { type: 1, data: "Comic Guest" },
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
  for (const id of ["stickies", "tips"]) try { reg.killApp(id); } catch {}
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
      try { await vfs.mkdir(cur); } catch {}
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
  await page.screenshot({ path: `${SHOTS}/${name}`, animations: "disabled", clip: box });
  return box;
};

let roomShot = false;
for (let i = 0; i < 160; i++) {
  await page.waitForTimeout(150);
  await page.evaluate(async () => {
    const reg = await import("/js/app-registry.ts");
    for (const id of ["stickies", "tips"]) try { reg.killApp(id); } catch {}
  });

  if (
    !roomShot &&
    interesting.some((t) => /filled \d+/i.test(t))
  ) {
    const ok = await page.evaluate(() =>
      [...document.querySelectorAll('.tk-window[app="wine"]')].some((w) => {
        const label = w.querySelector(".cb-title-label")?.textContent || "";
        return /Microsoft Comic Chat/i.test(label) && w.offsetWidth > 300;
      }),
    );
    if (!ok) continue;
    // Wait for delayed re-paint + send chat
    await page.evaluate(() => {
      globalThis.__hostBot?.send("PRIVMSG #lobby :hello ComicGuest — chat lives!\r\n");
      globalThis.__hostBot?.send("PRIVMSG #lobby :Anyone for a panel?\r\n");
    });
    // Wait for deferred PageView paint + panel BitBlt (MM_TWIPS mode 6)
    for (let w = 0; w < 80; w++) {
      await page.waitForTimeout(200);
      if (interesting.some((t) => /wine-blt.*mode.?6|PageView paint after join/i.test(t))) {
        await page.waitForTimeout(2500);
        break;
      }
    }
    await page.evaluate(() => {
      globalThis.__hostBot?.send("PRIVMSG #lobby :second panel please\r\n");
    });
    await page.waitForTimeout(2000);
    roomShot = true;
    await page.evaluate(async () => {
      const reg = await import("/js/app-registry.ts");
      const wins = reg.appWindows("wine") || [];
      for (const w of wins) {
        w.classList?.remove("minimized");
        w.style.display = "";
        w.focus?.();
      }
    });
    await page.waitForTimeout(300);
    await snap("cc-live96-desktop.png");
    await copyFile(`${SHOTS}/cc-live96-desktop.png`, "/workspace/blog/assets/comic-chat-wine/desktop.png");
    await copyFile(`${SHOTS}/cc-live96-desktop.png`, `${SHOTS}/comic-chat-irc-working.png`);
    const box = await snapMain("cc-live96-window.png");
    if (box) {
      await copyFile(`${SHOTS}/cc-live96-window.png`, "/workspace/blog/assets/comic-chat-wine/window.png");
    }
    console.log("ROOM SHOT", box);
    break;
  }
}

const blt = interesting.some((t) => /wine-blt.*mode.?6|wine-blt/i.test(t));
const clip = interesting.some((t) => /wine-dptolp|wine-clipbox/i.test(t));
const unimp = interesting.filter((t) => /UNIMPLEMENTED|crash_unimplemented/i.test(t));
console.log("markers", JSON.stringify({ roomShot, blt, clip, unimp: unimp.slice(0, 5), filled: interesting.some((t) => /filled \d+/i.test(t)) }));
await writeFile(`${SHOTS}/cc-live96-interesting.json`, JSON.stringify(interesting, null, 2));
await browser.close();
console.log("done");
