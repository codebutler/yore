/** @import {GuestFsConn,GuestFsDevice} from "../../sdk/lib/linux/internal/guest-fs.ts" */
// guest-fs-shot.mjs — visual + behavioral verification for issue #472.
//
// Simulates the guest side ENTIRELY in the browser: a MemVfs seeded with a
// Nix-shaped tree (symlinked system profile + .desktop entries) behind the
// VENDORED 9P server, "dialed in" through a fake vsock device to the real
// serveGuestFs — which mounts /Linux into the real pc VFS via the real
// guest-9p client backend. Then exercises the real surfaces: Filer browsing
// the mount, and the Linux tray menu's Applications category submenus.
//
// Usage: node scripts/e2e/guest-fs-shot.mjs [port] [outDir]

import { chromium } from "playwright";

const port = process.argv[2] || "8722";
const outDir = process.argv[3] || ".screenshots/claude/github-issue-472-jo031b";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on("pageerror", (e) => {
  console.log("[pageerror]", e.message);
});

await page.goto(`http://localhost:${port}/?user=eric`, { waitUntil: "networkidle" });
await page.waitForTimeout(1500);

// Freeze animations + hide boot windows (welcome sticky / tips) for clean shots.
await page.evaluate(() => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(
    "*, *::before, *::after { animation: none !important; transition: none !important; }",
  );
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  for (const w of document.querySelectorAll(".yore-window")) {
    if (w instanceof HTMLElement) w.style.display = "none";
  }
});

// ── Simulate the guest's ninepd dialing in, mounting /Linux for real ──────
const mounted = await page.evaluate(async () => {
  const { createNinePServer } = await import("/vendor/linux-wasm/runtime/ninep/server.ts");
  const { MemVfs } = await import("/vendor/linux-wasm/runtime/ninep/mem-vfs.ts");
  const { serveGuestFs } = await import("/sdk/lib/linux/internal/guest-fs.ts");
  const vfs = await import("/sdk/system/files.ts");

  /** @param {string} name @param {string} exec @param {string} categories @param {string} [comment] */
  const desktop = (name, exec, categories, comment = "") =>
    `[Desktop Entry]\nType=Application\nName=${name}\nExec=${exec} %U\nComment=${comment}\nCategories=${categories}\n`;
  const guest = MemVfs.from({
    bin: { sh: "#!" },
    etc: { "os-release": 'ID=nix-wasm\nPRETTY_NAME="pc Linux (wasm)"\n' },
    nix: {
      store: {
        "0g1k-gnome-games-7.0": {
          share: {
            applications: {
              "gnome-mahjongg.desktop": desktop(
                "Mahjongg",
                "gnome-mahjongg",
                "GNOME;GTK;Game;LogicGame;",
                "Disassemble a pile of tiles by removing matching pairs",
              ),
              "gnome-mines.desktop": desktop("Mines", "gnome-mines", "GNOME;GTK;Game;LogicGame;"),
              "gnome-sudoku.desktop": desktop(
                "Sudoku",
                "gnome-sudoku",
                "GNOME;GTK;Game;LogicGame;",
              ),
              "gnome-klotski.desktop": desktop(
                "Klotski",
                "gnome-klotski",
                "GNOME;GTK;Game;LogicGame;",
              ),
              "gcalctool.desktop": desktop(
                "Calculator",
                "gcalctool",
                "GNOME;GTK;Utility;Calculator;",
              ),
              "galculator.desktop": desktop("galculator", "galculator", "GTK;Utility;Calculator;"),
              "wl-eyes.desktop": desktop("Eyes", "wl-eyes", "Utility;"),
              "gimp.desktop": desktop(
                "GNU Image Manipulation Program",
                "gimp",
                "Graphics;2DGraphics;",
              ),
              "mystery.desktop": desktop("Mystery App", "mystery", ""),
              "hidden.desktop":
                "[Desktop Entry]\nType=Application\nName=Hidden\nExec=h\nNoDisplay=true\n",
            },
          },
        },
        "9zzz-system": { sw: {}, etc: {} },
      },
    },
    run: {},
    home: { root: {} },
    tmp: {},
  });
  await guest.write("/run/current-system", { type: "alias", target: "/nix/store/9zzz-system" });
  await guest.write("/nix/store/9zzz-system/sw/share", {
    type: "alias",
    target: "../../0g1k-gnome-games-7.0/share",
  });

  const server = createNinePServer({ vfs: guest });
  /** @type {Map<number,(conn:GuestFsConn)=>void>} */
  const listeners = new Map();
  /** @type {GuestFsDevice} */
  const device = {
    listen: (p, cb) => listeners.set(p, cb),
    unlisten: (p) => listeners.delete(p),
  };
  serveGuestFs(device, { vfs });
  // Dial in as the guest.
  /** @type {(bytes:Uint8Array)=>void} */
  let onData = () => {};
  const cb = listeners.get(1025);
  if (!cb) throw new Error("Guest filesystem listener was not registered");
  cb({
    onData: (fn) => {
      onData = fn;
    },
    onClose: () => {},
    write: (bytes) => {
      void server.handle(bytes).then((r) => {
        onData(r);
      });
    },
    close: () => {},
  });
  await new Promise((r) => setTimeout(r, 300));
  const root = await vfs.stat("/Linux");
  const apps = await vfs.list("/Linux/run/current-system/sw/share/applications");
  return { root: root?.type, appCount: apps.length };
});
console.log("mounted /Linux:", JSON.stringify(mounted));
if (mounted.root !== "folder") throw new Error("/Linux did not mount");

// ── Shot 1: Filer browsing the live guest FS ──────────────────────────────
await page.evaluate(async () => {
  const { loadAppModule } = await import("/sdk/system/apps.ts");
  const filer = await loadAppModule("filer");
  filer.openFile({ path: "/Linux/run/current-system/sw/share/applications" });
});
await page.waitForTimeout(1200);
await page.evaluate(() => {
  const win = document.querySelector('.yore-window[app="filer"]');
  if (!win) throw new Error("no filer window");
  if (getComputedStyle(win).opacity !== "1") throw new Error("filer window not painted");
});
await page.screenshot({ path: `${outDir}/filer-linux-mount.png` });

// ── Shot 2: tray menu with the Applications category submenus ─────────────
await page.evaluate(async () => {
  const win = document.querySelector('.yore-window[app="filer"]');
  if (win instanceof HTMLElement) win.style.display = "none";
  const { loadLinuxApp } = await import("/scripts/e2e/lib/linux-app.ts");
  (await loadLinuxApp()).ensureTray();
});
await page.getByRole("button", { name: "Linux", exact: true }).click();
await page.waitForTimeout(400);
// Hover "Applications" to open the category flyout, then "Games".
await page.locator(".yore-context-menu-item", { hasText: "Applications" }).first().hover();
await page.waitForTimeout(600);
await page.locator(".yore-context-menu-item", { hasText: "Games" }).first().hover();
await page.waitForTimeout(600);
const menuText = await page.evaluate(() =>
  [...document.querySelectorAll(".yore-context-menu-item")].map((e) => e.textContent.trim()),
);
console.log("menu items:", JSON.stringify(menuText));
await page.screenshot({ path: `${outDir}/tray-menu-categories.png` });

// ── Behavioral check: a Games item routes into launchGuestApp ─────────────
// (kernel isn't booted in the sandbox — clicking would try to boot; instead
// assert the structural contract: every leaf item exists per category.)
const expectGames = ["Klotski", "Mahjongg", "Mines", "Sudoku"];
for (const g of expectGames) {
  if (!menuText.some((t) => t === g)) throw new Error("missing Games entry: " + g);
}

await browser.close();
console.log("OK — screenshots in", outDir);
