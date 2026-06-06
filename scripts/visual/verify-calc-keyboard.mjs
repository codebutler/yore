// Live verification of Calc physical-keyboard parity (v1 js/apps/calc onKey):
// digits, the four operators incl. the 'x'/'X' multiply alias, '=' / Enter, '%',
// Backspace (delete-last-digit), clear, and the modifier-chord bail. Drives REAL
// page.keyboard presses (the broker routes to the focused Calc window) and reads
// the [data-calc-display] LCD after each — never dispatchEvent (which skips the
// host keydown the broker listens on).
import { chromium } from "playwright";

const results = [];
const ok = (n, p, d = "") => { results.push({ n, p }); console.log(`${p ? "PASS" : "FAIL"}  ${n}${d ? "  — " + d : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1100, height: 820 } });
const page = await context.newPage();
const errs = [];
page.on("pageerror", (e) => errs.push(e.message));

await page.goto("http://localhost:8000/index.html?user=test", { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!globalThis.__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => globalThis.__pcBoot.launchApp("calc"));
await page.locator("[data-calc-display]").first().waitFor({ timeout: 15000 });
await page.waitForTimeout(300);

const disp = () => page.evaluate(() => globalThis.__pcBoot.winRoot("[data-calc-display]")?.querySelector("[data-calc-display]")?.textContent ?? "");
const type = async (keys) => { for (const k of keys) { await page.keyboard.press(k); await page.waitForTimeout(40); } };

// 12 + 3 = 15 (digits, '+', Enter)
await type(["1", "2", "+", "3", "Enter"]);
ok("digits + '+' + Enter: 12 + 3 = 15", (await disp()) === "15", `display=${await disp()}`);

// clear via 'c', then the 'x' multiply alias: 6 x 7 = 42
await type(["c", "6", "x", "7", "="]);
ok("'x' aliases multiply: 6 x 7 = 42", (await disp()) === "42", `display=${await disp()}`);

// 'X' (shift) alias too: clear, 8 X 2 = 16
await type(["Escape", "8"]);
await page.keyboard.press("Shift+X");
await page.waitForTimeout(40);
await type(["2", "="]);
ok("'X' (shifted) aliases multiply: 8 X 2 = 16", (await disp()) === "16", `display=${await disp()}`);

// Backspace mid-operand: clear, type 1234, backspace twice → 12
await type(["c", "1", "2", "3", "4", "Backspace", "Backspace"]);
ok("Backspace deletes last digits: 1234 → 12", (await disp()) === "12", `display=${await disp()}`);

// Backspace to single digit then past it → 0, then fresh digit
await type(["Backspace", "Backspace"]); // 12 → 1 → 0
ok("Backspace past the last digit resets to 0", (await disp()) === "0", `display=${await disp()}`);
await type(["9"]);
ok("a digit after the reset starts fresh (not '09')", (await disp()) === "9", `display=${await disp()}`);

// Percent: clear, 200, '%' → 2 (cur/100 with no pending op)
await type(["c", "2", "0", "0", "%"]);
ok("'%' divides by 100: 200% → 2", (await disp()) === "2", `display=${await disp()}`);

// Modifier chord is ignored (Ctrl+5 must NOT enter a 5): clear → 0, Ctrl+5 → still 0
await type(["c"]);
await page.keyboard.press("Control+5");
await page.waitForTimeout(60);
ok("a modifier chord (Ctrl+5) is left for the host (display stays 0)", (await disp()) === "0", `display=${await disp()}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
