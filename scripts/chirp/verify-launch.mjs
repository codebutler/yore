import { chromium } from "playwright";
const PORT = process.env.PORT || "8099";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto(`http://localhost:${PORT}/?user=Tester`);
await page.evaluate(async () => {
  const reg = await import("/js/app-registry.js");
  await reg.openApp("chirp");
});
await page.waitForSelector('cb-window[app="chirp"]', { timeout: 5000 });
await page.locator('cb-window[app="chirp"]').screenshot({ path: "/tmp/chirp-scaffold.png" });
console.log("launch verify: PASS");
await browser.close();
