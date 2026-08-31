// Real-input and visual-parity proof for the TCP/IP Settings migration in #950.

import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = (process.env.YORE_E2E_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const out = process.env.YORE_E2E_SHOT_DIR || "/tmp";
const errors = [];
const browser = await chromium.launch({
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
page.on("pageerror", (error) => errors.push(String(error?.stack || error?.message || error)));

try {
  const user = `Retained Network ${Date.now().toString(36)}`;
  await page.goto(`${base}/?user=${encodeURIComponent(user)}&saver=0&welcome=0`, {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("#yore-taskbar", { timeout: 20_000 });
  await page.evaluate(async () => {
    const registry = await import("/js/app-registry.ts");
    await registry.openApp("settings-network");
  });

  const win = page.locator('.yore-window[app="settings-network"]');
  await win.getByText("Enable virtual network", { exact: true }).waitFor();
  await page.waitForFunction(
    (selector) => getComputedStyle(document.querySelector(selector)).opacity === "1",
    '.yore-window[app="settings-network"]',
  );
  await win.screenshot({ path: `${out}/pc-950-network-general.png` });

  await win.getByRole("tab", { name: "LAN", exact: true }).click();
  await win.getByText("Enable DHCP Server", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/pc-950-network-lan.png` });

  await win.getByRole("tab", { name: "Services", exact: true }).click();
  await win.getByText("Service", { exact: true }).waitFor();
  await win.screenshot({ path: `${out}/pc-950-network-services.png` });
  const copyButton = win.getByRole("button", { name: "Copy", exact: true }).first();
  await copyButton.click();
  await win.getByRole("button", { name: "Copied!", exact: true }).waitFor();

  await win.getByRole("tab", { name: "Internet", exact: true }).click();
  await win
    .getByText("Route guest traffic to the internet (Wisp uplink)", { exact: true })
    .waitFor();
  const provider = win.locator('select:has(option[value="custom"])');
  if (await provider.count()) {
    await provider.selectOption("custom");
  } else {
    await win.getByRole("button", { name: "Mercury (demo)", exact: true }).click();
    await page.getByRole("menu").getByText("Custom relay", { exact: true }).click();
  }
  await win.getByPlaceholder("wss://relay.example.com/").waitFor();
  await win.screenshot({ path: `${out}/pc-950-network-internet.png` });

  await win.getByRole("button", { name: "Cancel", exact: true }).click();
  await win.waitFor({ state: "hidden" });
  assert.deepEqual(errors, []);
  console.log(
    "PASS TCP/IP tabs, provider controls, clipboard command, data views, and cancel lifecycle",
  );
  for (const name of ["general", "lan", "services", "internet"]) {
    console.log(`SHOT ${out}/pc-950-network-${name}.png`);
  }
} finally {
  await browser.close();
}
