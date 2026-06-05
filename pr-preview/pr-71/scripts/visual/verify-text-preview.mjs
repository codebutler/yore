// Live verification of the Text markdown/HTML preview pane (dev server :8000).
// Triggers the preview by externally renaming the draft to a .md path (which
// followById picks up → previewKind flips → the pane shows), then exercises the
// eye-toggle + splitter drag with REAL mouse. The window (editor + preview +
// chrome) is one body-level shadow host → queried via winRoot("[data-code-editor]").
import { chromium } from "playwright";

const URL = "http://localhost:8000/index.html?user=test";
const results = [];
const ok = (name, pass, detail = "") => { results.push({ name, pass }); console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`); };

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
page.on("pageerror", (e) => console.log("PAGEERROR:", e.message));

await page.goto(URL, { waitUntil: "domcontentloaded" });
await page.waitForFunction(() => !!(globalThis).__pcBoot?.launchApp, null, { timeout: 30000 });
await page.evaluate(() => (globalThis).__pcBoot.launchApp("text"));
await page.waitForFunction(() => !!(globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector(".cm-content"), null, { timeout: 15000 });
await page.waitForTimeout(450);

const q = (fn, arg) => page.evaluate(fn, arg);

// the preview pane (Webview iframe) + eye-toggle state, read inside the shadow
const previewState = () => q(() => {
  const root = (globalThis).__pcBoot.winRoot("[data-code-editor]");
  const iframe = root?.querySelector("iframe");
  const eye = root?.querySelector("[data-preview-toggle]");
  // the preview pane = the Box wrapping the Webview's [data-webview] box
  const pane = iframe?.closest("[data-webview]")?.parentElement ?? null;
  const paneVisible = pane ? getComputedStyle(pane).display !== "none" : false;
  return {
    hasIframe: !!iframe,
    iframeVisible: iframe ? getComputedStyle(iframe).offsetParent !== null || (iframe.getBoundingClientRect().width > 0) : false,
    paneVisible,
    srcdoc: iframe?.getAttribute("srcdoc") ?? "",
    eyeVisible: eye ? getComputedStyle(eye).display !== "none" : false,
    eyePressed: eye?.getAttribute("aria-pressed") ?? null,
    editorWidth: Math.round(root?.querySelector("[data-code-editor]")?.getBoundingClientRect().width ?? 0),
  };
});

// ── 0. plain .txt draft → NO preview, eye hidden ──────────────────────────────
const initial = await previewState();
ok("plain draft: eye-toggle hidden (no preview for .txt)", initial.eyeVisible === false, `eyeVisible=${initial.eyeVisible}`);
ok("plain draft: preview pane hidden", initial.paneVisible === false, `paneVisible=${initial.paneVisible}`);

// ── type markdown, then rename the draft to .md (followById → preview shows) ──
const editorPt = await q(() => {
  const cm = (globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector(".cm-content");
  const r = cm?.getBoundingClientRect();
  return r ? { x: r.x + 20, y: r.y + 14 } : null;
});
await page.mouse.click(editorPt.x, editorPt.y);
await page.keyboard.type("# Hello Preview\n\nSome **bold** and a [link](https://x).");
await page.waitForTimeout(120);

const draftPath = await q(async () => {
  const list = await (globalThis).__pcBoot.vfs.list("/Home/Library/Text/Drafts").catch(() => []);
  return list.find((e) => /Draft/.test(e.path))?.path ?? null;
});
const mdPath = draftPath.slice(0, draftPath.lastIndexOf("/")) + "/notes.md";
await q(async ([p, n]) => (globalThis).__pcBoot.vfs.rename(p, n), [draftPath, mdPath]);
await page.waitForTimeout(600); // followById onPath → preview effect → 200ms render debounce

// ── 1. .md → preview pane + iframe render ─────────────────────────────────────
const shown = await previewState();
ok("md file: preview pane shows", shown.paneVisible === true, `paneVisible=${shown.paneVisible}`);
ok("md file: iframe present", shown.hasIframe === true);
ok("md file: eye-toggle visible + pressed", shown.eyeVisible === true && shown.eyePressed === "true", `vis=${shown.eyeVisible} pressed=${shown.eyePressed}`);
ok("preview rendered markdown (h1 + strong + link)", /<h1[^>]*>Hello Preview<\/h1>/.test(shown.srcdoc) && /<strong>bold<\/strong>/.test(shown.srcdoc) && /<a href="https:\/\/x"/.test(shown.srcdoc), `srcdoc[0..120]=${JSON.stringify(shown.srcdoc.slice(0, 120))}`);
await page.screenshot({ path: "text-preview-md.png" });

// ── 2. live re-render: type more → srcdoc updates ─────────────────────────────
await page.mouse.click(editorPt.x, editorPt.y);
await page.keyboard.press("End");
await page.keyboard.type("\n\n## Second heading");
await page.waitForTimeout(400); // > PREVIEW_DEBOUNCE_MS
const afterEdit = await previewState();
ok("preview live re-renders on edit (h2 appears)", /<h2[^>]*>Second heading<\/h2>/.test(afterEdit.srcdoc), `srcdoc tail=${JSON.stringify(afterEdit.srcdoc.slice(-120))}`);

// ── 3. eye-toggle hides the preview (real click) ──────────────────────────────
const eyePt = await q(() => {
  const eye = (globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector("[data-preview-toggle]");
  const r = eye?.getBoundingClientRect();
  return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
});
const widthBefore = shown.editorWidth;
await page.mouse.click(eyePt.x, eyePt.y);
await page.waitForTimeout(200);
const hidden = await previewState();
ok("eye-toggle hides preview", hidden.paneVisible === false && hidden.eyePressed === "false", `paneVisible=${hidden.paneVisible} pressed=${hidden.eyePressed}`);
ok("editor reclaims full width when preview hidden", hidden.editorWidth > widthBefore, `before=${widthBefore} after=${hidden.editorWidth}`);
await page.mouse.click(eyePt.x, eyePt.y); // re-show for the splitter test
await page.waitForTimeout(200);

// ── 4. splitter drag resizes the editor/preview ratio (real drag) ─────────────
const beforeDrag = (await previewState()).editorWidth;
const splitPt = await q(() => {
  const sp = (globalThis).__pcBoot.winRoot("[data-code-editor]")?.querySelector("[data-splitter]");
  const r = sp?.getBoundingClientRect();
  return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
});
if (splitPt) {
  await page.mouse.move(splitPt.x, splitPt.y);
  await page.mouse.down();
  await page.mouse.move(splitPt.x - 120, splitPt.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const afterDrag = (await previewState()).editorWidth;
  ok("splitter drag narrows the editor pane", afterDrag < beforeDrag - 40, `before=${beforeDrag} after=${afterDrag}`);
} else {
  ok("splitter present for drag", false, "no [data-splitter]");
}

await page.screenshot({ path: "text-preview-final.png" });
await browser.close();

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) { console.log("FAILED:", failed.map((f) => f.name).join("; ")); process.exit(1); }
