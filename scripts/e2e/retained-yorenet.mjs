// Real-input and visual-parity proof for the consolidated YoreNet Settings migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
page.on("pageerror", (error) => errors.push(String(error.stack || error.message || error)));

try {
  const user = `Retained YoreNet ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0&mocknet=1`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const vfs = await import("/sdk/system/files.ts");
    /** @param {string} path */
    const mkdirp = async (path) => {
      let current = "";
      for (const part of path.split("/").filter(Boolean)) {
        current += `/${part}`;
        if (current !== "/Home" && !(await vfs.stat(current))) await vfs.mkdir(current);
      }
    };
    await mkdirp("/Home/Library/Web/Public/assets");
    await vfs.write("/Home/Library/Web/Public/index.html", {
      type: "webpage",
      name: "index.html",
      body: "<h1>Retained Tree</h1>",
    });
    await vfs.write("/Home/Library/Web/Public/assets/site.css", {
      type: "text",
      name: "site.css",
      body: "body { color: navy; }",
    });
    const registry = await import("/sdk/system/apps.ts");
    await registry.openApp("settings-yorenet");
  });

  const win = page.locator('.yore-window[app="settings-yorenet"]');
  await win.getByText("YoreNet Fabric", { exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-yorenet"]',
  );
  await win.screenshot({ path: `${out}/pc-950-yorenet-status.png` });

  await win.getByRole("tab", { name: /File Sharing/ }).click();
  await win.getByText("Peers can browse & drop files.", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/pc-950-yorenet-sharing.png` });

  await win.getByRole("tab", { name: /Web Site/ }).click();
  await win.getByText("Total requests", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/pc-950-yorenet-web.png` });
  await win.getByRole("button", { name: "Live KV", exact: true }).click();
  await win.getByText(/Live data\. Visitors interact with this/).waitFor();
  await win.getByRole("button", { name: "Files", exact: true }).click();
  await win.getByText(/Read-only here/).waitFor();
  const filesTree = win.getByRole("tree");
  await filesTree.getByRole("treeitem", { name: "index.html" }).click();
  assert.equal(
    await filesTree.getByRole("treeitem", { name: "index.html" }).getAttribute("aria-selected"),
    "true",
  );
  assert.deepEqual(await filesTree.getByRole("treeitem").allInnerTexts(), [
    "assets",
    "site.css",
    "index.html",
    "index.md",
  ]);
  await win.screenshot({ path: `${out}/pc-950-yorenet-files.png` });
  await win.getByRole("button", { name: "Request Log", exact: true }).click();
  await win.getByText(/In-memory only/).waitFor();

  await win.getByRole("tab", { name: /Remote Shell/ }).click();
  await win.getByText(/Telnet \(:23\) is plaintext/, { exact: false }).waitFor();
  const shellToggle = win.getByRole("checkbox", { name: "Enabled", exact: true });
  const initiallyChecked = await shellToggle.isChecked();
  await shellToggle.click();
  assert.equal(await shellToggle.isChecked(), !initiallyChecked);
  await shellToggle.click();
  assert.equal(await shellToggle.isChecked(), initiallyChecked);
  await win.screenshot({ path: `${out}/pc-950-yorenet-shell.png` });

  await page.evaluate(async () => {
    const registry = await import("/sdk/system/apps.ts");
    await registry.quitApp("settings-yorenet");
  });
  await win.waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("PASS YoreNet service tabs, live toggle, and close lifecycle");
  for (const name of ["status", "sharing", "web", "files", "shell"]) {
    console.log(`SHOT ${out}/pc-950-yorenet-${name}.png`);
  }
} finally {
  await browser.close();
}
