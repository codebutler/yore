// Real runtime + visual-parity proof for the Wren droplet console migration.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const shot = process.env.YORE_E2E_SHOT_NAME || "pc-950-retained-droplet.png";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained Droplet ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForFunction(() => document.body.innerText.includes("Trash"), null, {
    timeout: 20_000,
  });

  await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    const entry = await vfs.write("/Home/DropletProof.wren", {
      type: "wren",
      creator: "scribe",
      body: [
        'System.print("boot line")',
        "class Main is Droplet {",
        '  static onRun() { System.print("onRun line") }',
        "}",
      ].join("\n"),
    });
    // As if typed in Scribe: a script from elsewhere asks before it runs.
    const { noteScriptEdited } = await import("/sdk/system/scripting.ts");
    await noteScriptEdited(entry.id, "", entry.body);
    const droplets = await import("/sdk/wren/droplets.ts");
    await droplets.runWrenEntry(entry);
  });

  const win = page.locator('.yore-window[app="droplet:DropletProof"]');
  await win.getByText("// running DropletProof.wren", { exact: true }).waitFor();
  await win.getByText("boot line", { exact: true }).waitFor();
  await win.getByText("onRun line", { exact: true }).waitFor();
  await win.getByText("Closing this console quits the droplet.", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/${shot}` });

  assert.deepEqual(errors, []);
  console.log("PASS Wren droplet runtime output and console status");
  console.log(`SHOT ${out}/${shot}`);
} finally {
  await browser.close();
}
