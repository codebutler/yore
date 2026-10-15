// Browser half of the Page blocks comparison (the Skia half is
// scripts/native/page-blocks-gpu.test.ts). Opens the shared fixture in Page at
// the same window geometry and reports each probe's caret place relative to
// the editor's content box, as the native test does.
//
//   bunx agent-browser --session <s> open "http://localhost:<port>/?user=E&saver=0&welcome=0"
//   bunx agent-browser --session <s> eval "(async()=>{const m=await import('/docs/repros/page-blocks.mjs');return JSON.stringify(await m.run())})()"
import { prepare } from "./page-editing.mjs";
import {
  PAGE_BLOCKS_FIXTURE,
  PAGE_BLOCKS_PROBES,
  PAGE_TABLES_FIXTURE,
  PAGE_TABLES_PROBES,
  PAGE_FLOATS_FIXTURE,
  PAGE_FLOATS_PROBES,
  PAGE_OBJECTS_FIXTURE,
  PAGE_EXPORT_FIXTURE,
  PAGE_SPANS_FIXTURE,
  PAGE_SPANS_PROBES,
  PAGE_PASTE_SHEETS,
} from "./page-blocks-fixture.ts";

function content(root = document) {
  for (const element of root.querySelectorAll("*")) {
    if (element.classList.contains("write-editor")) return element;
    if (element.shadowRoot) {
      const found = content(element.shadowRoot);
      if (found) return found;
    }
  }
}

// Dark mode: `bunx agent-browser --session <s> set media dark` before running.
export const run = () => measure(PAGE_BLOCKS_FIXTURE, PAGE_BLOCKS_PROBES);
export const runTables = () => measure(PAGE_TABLES_FIXTURE, PAGE_TABLES_PROBES);
export const runFloats = () => measure(PAGE_FLOATS_FIXTURE, PAGE_FLOATS_PROBES);
// The objects journey's document at its window (720 × 600). Click the
// FancyText and its float bar's right button with real input, then
// `objectBoxes()` reports the art and the bar relative to the editor.
export const runObjects = () => measure(PAGE_OBJECTS_FIXTURE, [], 600);
// Page's exports of PAGE_EXPORT_FIXTURE as plain data — Markdown (from the
// node tree), the styled blocks and the standalone HTML — in the light
// scheme (`set media light`); docs/repros/page-exports.browser.json.
export async function runExports() {
  const { page } = await prepareExports();
  const { richTextToMarkdown } = await import("/sdk/gui/rich-text-export.ts");
  const { toRichTextBlocks } = await import("/sdk/gui/internal/document-blocks.ts");
  return {
    markdown: richTextToMarkdown(await page.surface.checkpointTree()),
    blocks: toRichTextBlocks(page.surface.getDocument().blocks),
    standalone: await page.surface.checkpointStandaloneHtml(),
  };
}
// Page's PDF export of PAGE_EXPORT_FIXTURE, base64 (the native half writes
// page-export.pdf from scripts/native/page-blocks-gpu.test.ts):
//   bunx agent-browser --session <s> eval "(async()=>(await import('/docs/repros/page-blocks.mjs')).runExportPdf())()" | tr -d '"' | base64 -d > browser.pdf
export async function runExportPdf() {
  const { page } = await prepareExports();
  const bytes = await page.surface.exportPdf();
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function prepareExports() {
  await prepare(PAGE_EXPORT_FIXTURE);
  const { getAllInstanceWindows } = await import("/sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("/sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("/apps/page/driver.ts");
  const page = getAllInstanceWindows("page")
    .map((win) => getWindowInstance(win, pageWindowInstanceKey))
    .find(Boolean);
  return { page };
}

export function objectBoxes() {
  const editor = content();
  const box = editor.getBoundingClientRect();
  const rel = (rect) => [
    +(rect.left - box.left).toFixed(2),
    +(rect.top - box.top).toFixed(2),
    +rect.width.toFixed(2),
    +rect.height.toFixed(2),
  ];
  const bar = [...editor.getRootNode().querySelectorAll('[aria-label="Image layout"]')].find(
    (el) => el.getBoundingClientRect().width,
  );
  return {
    editor: [box.left, box.top, box.width, box.height],
    objects: [...editor.querySelectorAll("svg.fancytext, img.clipart")].map((el) =>
      rel(el.getBoundingClientRect()),
    ),
    bar: bar ? rel(bar.getBoundingClientRect()) : null,
    html: editor.innerHTML.slice(0, 400),
  };
}

async function measure(fixture, probes, height = 1000) {
  await prepare(fixture);
  const { getAllInstanceWindows } = await import("/sdk/system/windows/mount.ts");
  getAllInstanceWindows("page")[0].move(120, 40, 720, height);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const editor = content();
  const box = editor.getBoundingClientRect();
  const out = {};
  for (const probe of probes) {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let found = null;
    // A probe may cross nodes ("2 x"): match its first character's node.
    const whole = editor.textContent;
    // The second character: a caret at a block's first offset may belong to
    // the block before it.
    let target = whole.indexOf(probe) + 1;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (target < node.data.length) {
        found = { node, offset: target };
        break;
      }
      target -= node.data.length;
    }
    const range = document.createRange();
    range.setStart(found.node, found.offset);
    range.setEnd(found.node, found.offset + 1);
    const rect = range.getClientRects()[0];
    out[probe] = [
      +(rect.left - box.left).toFixed(2),
      +(rect.top + rect.height / 2 - box.top).toFixed(2),
    ];
  }
  // The embedded art's boxes too, where there is any.
  out.objects = [...editor.querySelectorAll("svg.fancytext, img.clipart")].map((element) => {
    const rect = element.getBoundingClientRect();
    return [
      +(rect.left - box.left).toFixed(2),
      +(rect.top - box.top).toFixed(2),
      +rect.width.toFixed(2),
      +rect.height.toFixed(2),
    ];
  });
  return out;
}
export const runSpans = () => measure(PAGE_SPANS_FIXTURE, PAGE_SPANS_PROBES);

// A foreign paste at the caret Page opens with (the document's start):
// Sheets' HTML through a real paste event on the editor's input receiver
// (the browser's clipboard path), then the document's HTML. The native half
// is scripts/native/page-paste-gpu.test.ts.
export async function runPaste() {
  await prepare("<p>Start</p>");
  const editor = content();
  const input = editor.getRootNode().querySelector("textarea");
  input.focus();
  const data = new DataTransfer();
  data.setData("text/html", PAGE_PASTE_SHEETS);
  data.setData("text/plain", "Merged\nTall\tB2\nB3");
  input.dispatchEvent(
    new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 600));
  const { getAllInstanceWindows } = await import("/sdk/system/windows/mount.ts");
  const { getWindowInstance } = await import("/sdk/system/windows/internal/window-instance.ts");
  const { pageWindowInstanceKey } = await import("/apps/page/driver.ts");
  const page = getAllInstanceWindows("page")
    .map((win) => getWindowInstance(win, pageWindowInstanceKey))
    .find(Boolean);
  return page.surface.getHtml();
}
