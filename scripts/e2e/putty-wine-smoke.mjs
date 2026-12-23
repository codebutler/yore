// Smoke: inject putty.exe into VFS, launch via Wine, screenshot + log.
import { installBrowserInspection } from "./lib/browser-inspection.mjs";
import { chromium } from "playwright";
import { readFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { startAndAnswer } from "./lib/emulated.mjs";

const BASE = process.env.BASE || "http://localhost:8000";
const EXE = process.argv[2] || "/tmp/putty/putty-0.60.exe";
const SHOTS = "/tmp/putty-shots";
await mkdir(SHOTS, { recursive: true });

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(installBrowserInspection);
/** @type {string[]} */
const logs = [];
page.on("pageerror", (e) => {
  logs.push("[pageerror] " + e.message);
  console.log("[pageerror]", e.message);
});
page.on("console", (m) => {
  const t = m.text();
  // Broad filter — dialog/window lifecycle is what we're debugging.
  if (
    /wine|putty|error|unimplemented|crash|WSA|sock|freeze|adopt|UNIMPLEMENTED|ShowWindow|CreateWindow|SetWindowText|Dialog|CreateDialog|view-open|Exit|Missing|wasm/i.test(
      t,
    )
  ) {
    logs.push("[console] " + t.slice(0, 500));
    console.log("[console]", t.slice(0, 500));
  }
});

await page.goto(BASE + "/?user=PuttyTest&mocknet=1");
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});
await page.evaluate(() => {
  localStorage.setItem("yore.berrrywine.decorations", "managed");
  localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
  localStorage.setItem("yore.berrrywine.cursorDebug", "1");
  localStorage.setItem("yore.berrrywine.verbose", "0");
  localStorage.setItem("yore.tips.disabled", "1");
  localStorage.setItem("yore.tips.showOnStartup", "0");
});
await page.reload();
await page.waitForFunction(() => navigator.serviceWorker.controller != null, null, {
  timeout: 60000,
});

const dismissTips = async () => {
  await page.evaluate(() => {
    for (const w of document.querySelectorAll(".yore-window")) {
      const app = w.getAttribute("app") || "";
      const label = w.querySelector(".yore-title-label")?.textContent || "";
      if (app === "stickies" || /tip of the day/i.test(label)) {
        const close = w.querySelector(".yore-close, .yore-close");
        if (close !== null && !(close instanceof HTMLElement))
          throw new Error("Wine close action is not an HTML element");
        close?.click();
        for (const b of w.querySelectorAll("button")) {
          if (/close/i.test(b.textContent || "")) b.click();
        }
      }
    }
  });
};
await dismissTips();

const exeBytes = await readFile(EXE);
const exeName = path.basename(EXE).toLowerCase();
const b64 = exeBytes.toString("base64");
console.log("Injecting", exeName, exeBytes.length, "bytes");

await page.evaluate(
  async ({ b64, name }) => {
    const vfs = await import("/sdk/system/files.ts");
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    for (const d of ["/Home/Programs", "/Home/Programs/PuTTY"]) {
      try {
        await vfs.mkdir(d);
      } catch {}
    }
    await vfs.write("/Home/Programs/PuTTY/" + name, {
      type: "file",
      blob: new Blob([bytes]),
      mime: "application/octet-stream",
      size: bytes.length,
      origName: name,
    });
  },
  { b64, name: exeName },
);

console.log("Launching via wine.openExe…");
const launchResult = await startAndAnswer(page, () =>
  page.evaluate(
    async ({ name }) => {
      const { loadWineApp } = await import("/scripts/e2e/lib/wine-app.ts");
      const wine = await loadWineApp();
      const p = "/Home/Programs/PuTTY/" + name;
      try {
        await wine.openExe(p);
        return { ok: true };
      } catch (e) {
        return { ok: false, err: String(e instanceof Error && e.stack ? e.stack : e) };
      }
    },
    { name: exeName },
  ),
);
console.log("launchResult", launchResult);

for (let i = 0; i < 45; i++) {
  await page.waitForTimeout(1000);
  const state = await page.evaluate(() => {
    const wins = [...document.querySelectorAll('.yore-window[app="berrrywine"]')];
    const dlg = document.querySelector("dialog.yore-dialog, .yore-dialog");
    return {
      wins: wins.map((w) => {
        if (!(w instanceof HTMLElement)) throw new Error("Wine window is not an HTML element");
        return {
          title: w.getAttribute("name") || w.querySelector(".yore-title-label")?.textContent || "",
          minimized: w.classList.contains("minimized"),
          w: w.offsetWidth,
          h: w.offsetHeight,
          visible: !!(w.offsetWidth && w.offsetHeight) && !w.classList.contains("minimized"),
          label: w.querySelector(".yore-title-label")?.textContent || "",
        };
      }),
      dlg: dlg
        ? {
            text: (dlg.textContent || "").replace(/\s+/g, " ").slice(0, 180),
            open: dlg instanceof HTMLDialogElement ? dlg.open : true,
          }
        : null,
    };
  });
  console.log(`t=${String(i + 1)}s`, JSON.stringify(state));
  await dismissTips();
  if (state.wins.some((w) => w.visible && w.w > 200 && w.h > 150)) {
    console.log("Visible wine window adopted");
    // Let Session-panel create + paints settle after deferred TVN_SELCHANGED.
    await page.waitForTimeout(2500);
    await dismissTips();
    // Dismiss freeze/"not responding" if a prior wedge left one up.
    await page.evaluate(() => {
      for (const b of document.querySelectorAll("dialog.yore-dialog button, .yore-dialog button")) {
        if (!(b instanceof HTMLElement)) throw new Error("Dialog action is not an HTML element");
        if (/wait|end|ok|close/i.test(b.textContent || "")) b.click();
      }
    });
    break;
  }
  if (state.dlg) {
    await page.evaluate(() => {
      for (const b of document.querySelectorAll("dialog.yore-dialog button, .yore-dialog button")) {
        if (!(b instanceof HTMLElement)) throw new Error("Dialog action is not an HTML element");
        if (/ok|close|cancel/i.test(b.textContent || "")) {
          b.click();
          break;
        }
      }
    });
  }
}

await page.screenshot({ path: path.join(SHOTS, "putty-after-launch.png"), fullPage: false });
console.log("Screenshot →", path.join(SHOTS, "putty-after-launch.png"));

const info = await page.evaluate(() => {
  const wins = [...document.querySelectorAll('.yore-window[app="berrrywine"]')];
  return wins.map((w) => {
    if (!(w instanceof HTMLElement)) throw new Error("Wine window is not an HTML element");
    const root = window.__pcE2E?.root(w);
    const canvas = root?.querySelector("canvas");
    /** @type {null|{w:number,h:number,nonZero?:number,transferred?:boolean,err?:string}} */
    let sample = null;
    if (canvas) {
      try {
        const ctx = canvas.getContext("2d");
        // Offscreen transferred — getContext may fail; try anyway
        const img = ctx?.getImageData(
          0,
          0,
          Math.min(40, canvas.width),
          Math.min(40, canvas.height),
        );
        if (img) {
          let nonZero = 0;
          for (let i = 0; i < img.data.length; i += 4) {
            if (img.data[i] || img.data[i + 1] || img.data[i + 2]) nonZero++;
          }
          sample = { w: canvas.width, h: canvas.height, nonZero };
        } else {
          sample = { w: canvas.width, h: canvas.height, transferred: true };
        }
      } catch (e) {
        sample = { err: String(e), w: canvas.width, h: canvas.height };
      }
    }
    return {
      title: w.getAttribute("name"),
      label: w.querySelector(".yore-title-label")?.textContent,
      className: w.className,
      rect: {
        w: w.offsetWidth,
        h: w.offsetHeight,
        min: w.classList.contains("minimized"),
      },
      canvas: sample,
    };
  });
});
console.log("wine info", JSON.stringify(info, null, 2));
await page.screenshot({ path: path.join(SHOTS, "putty-final.png") });
await browser.close();
console.log("Done. Unique log lines:", new Set(logs).size);
