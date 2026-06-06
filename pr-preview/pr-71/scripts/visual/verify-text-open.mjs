// Live verification that launching Text with a file opens THAT file (not a draft)
// and leaves NO stray draft (the launchArg() mount-time check skips createDraft).
// Exercises the file-open flow for a document app.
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
const MARKER = "Hello from a launched text file";
await page.evaluate(async (text) => {
  await globalThis.__pcBoot.vfs.write("/Home/note.txt", { type: "note", name: "note.txt", body: text });
}, MARKER);

const draftCount = () => page.evaluate(async () => {
  try { return (await globalThis.__pcBoot.vfs.list("/Home/Library/Text/Drafts")).length; }
  catch { return 0; }
});
const before = await draftCount();

await page.evaluate(() => globalThis.__pcBoot.launchApp("text", "/Home/note.txt"));
await page.locator("[data-code-editor] .cm-content").first().waitFor({ timeout: 20000 }).catch(() => {});
await page.waitForTimeout(600);

const editorText = await page.evaluate(() => {
  const root = globalThis.__pcBoot.winRoot("[data-code-editor]");
  return root?.querySelector("[data-code-editor] .cm-content")?.textContent ?? "";
});
ok("launchApp('text', path) opens that file's content (not a draft)", editorText.includes(MARKER), `editor=${JSON.stringify(editorText.slice(0, 48))}`);

const after = await draftCount();
ok("no stray draft created (launchArg skipped createDraft)", after === before, `draftsBefore=${before} draftsAfter=${after}`);

ok("no page errors", errs.length === 0, errs.slice(0, 2).join("; "));

await browser.close();
const failed = results.filter((x) => !x.p);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
