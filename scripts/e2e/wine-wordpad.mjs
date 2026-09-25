// wine-wordpad.mjs — WordPad (and Write→WordPad) must show a window under
// wine-assembly (GetCharWidthA + bundled MFC).
// Usage: node scripts/e2e/wine-wordpad.mjs [baseUrl]
import { chromium } from "playwright";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:8000";
const OUT = "/tmp/wine-wordpad";
await mkdir(OUT, { recursive: true });

async function ensureBins() {
  const dir = "/tmp/wine-bins";
  await mkdir(dir, { recursive: true });
  for (const name of ["wordpad.exe", "write.exe"]) {
    const path = `${dir}/${name}`;
    if (existsSync(path)) continue;
    const url = `https://pc-previews.eric-c6b.workers.dev/wine-assembly/binaries/win98-apps/${name}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`fetch ${name}: ${resp.status}`);
    await writeFile(path, Buffer.from(await resp.arrayBuffer()));
  }
}

await ensureBins();
const wordpadBytes = new Uint8Array(await readFile("/tmp/wine-bins/wordpad.exe"));
const writeBytes = new Uint8Array(await readFile("/tmp/wine-bins/write.exe"));

const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

const results = [];

{
  const engine = "assembly";
  for (const demo of [
    { id: "wordpad", label: "WordPad", bytes: wordpadBytes, name: "wordpad.exe" },
    { id: "write", label: "Write", bytes: writeBytes, name: "write.exe" },
  ]) {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const logs = [];
    page.on("console", (m) => {
      const t = m.text();
      logs.push(t);
      if (/status|Fatal|Failed|Showing|Launching|GetCharWidth|mfc42|Boot failed/i.test(t)) {
        console.log(`[${engine}/${demo.id}]`, t.slice(0, 220));
      }
    });

    await page.goto(`${BASE}/?user=wp${engine}${demo.id}&mocknet=1`, {
      waitUntil: "domcontentloaded",
      timeout: 120000,
    });
    await page.waitForFunction(
      () => !!document.querySelector("#yore-taskbar") && !!navigator.serviceWorker?.controller,
      null,
      { timeout: 90000 },
    );
    await page.evaluate(() => {
      localStorage.setItem("yore.boot.mobileWarningDismissed", "1");
    });
    await page.reload({ waitUntil: "domcontentloaded", timeout: 120000 });
    await page.waitForFunction(
      () => !!document.querySelector("#yore-taskbar") && !!navigator.serviceWorker?.controller,
      null,
      { timeout: 90000 },
    );

    // Install + launch via openExe (companions + bundled runtime DLLs).
    const launch = await page.evaluate(
      async ({ demoId }) => {
        const { loadAppModule } = await import("/js/app-registry.ts");
        const { installDemo, exePath, demoDlls } = await import("/js/apps/wine/demos-store.ts");
        const { WINE_DEMOS } = await import("/js/apps/wine/catalog.ts");
        const demo = WINE_DEMOS.find((d) => d.id === demoId);
        if (!demo) return { ok: false, err: "demo missing" };
        await installDemo(demo);
        const path = exePath(demo);
        const wine = await loadAppModule("wine");
        if (typeof wine?.openExe !== "function") return { ok: false, err: "no openExe" };
        await wine.openExe(path, {
          args: demo.args,
          winver: demo.winver,
          dlls: demoDlls(demo),
        });
        return { ok: true, path };
      },
      { demoId: demo.id },
    );

    const t0 = Date.now();
    let showing = false;
    let fatal = null;
    while (Date.now() - t0 < 120000) {
      // Assembly adopts a .yore-window titled WordPad.
      const asmWin = await page.evaluate(() =>
        [...document.querySelectorAll('.yore-window[app="wine"]')].some((w) => {
          if (w.classList.contains("minimized")) return false;
          const t =
            w.getAttribute("name") ||
            w.querySelector(".yore-title-label, .yore-title-label")?.textContent ||
            "";
          return /wordpad/i.test(t);
        }),
      );
      showing = asmWin;
      const fatalLine = logs.find((l) =>
        /Fatal:|Boot failed|never showed a window|exited before opening|Couldn.t start/i.test(l),
      );
      if (fatalLine && !showing) {
        fatal = fatalLine;
        break;
      }
      if (showing) break;
      await page.waitForTimeout(500);
    }

    const shot = `${OUT}/${engine}-${demo.id}.png`;
    await page.screenshot({ path: shot, fullPage: false });
    await writeFile(`${OUT}/${engine}-${demo.id}.log`, logs.join("\n"));
    const row = {
      engine,
      demo: demo.id,
      launch,
      showing,
      fatal,
      ms: Date.now() - t0,
      shot,
    };
    results.push(row);
    console.log(JSON.stringify(row));
    await page.close();
  }
}

await writeFile(`${OUT}/summary.json`, JSON.stringify(results, null, 2));
await browser.close();
const ok = results.every((r) => r.showing && !r.fatal);
if (!ok) process.exit(1);
