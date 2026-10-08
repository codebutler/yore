// Browser half of the Page blocks comparison (the Skia half is
// scripts/native/page-blocks-gpu.test.ts). Opens the shared fixture in Page at
// the same window geometry and reports each probe's caret place relative to
// the editor's content box, as the native test does.
//
//   bunx agent-browser --session <s> open "http://localhost:<port>/?user=E&saver=0&welcome=0"
//   bunx agent-browser --session <s> eval "(async()=>{const m=await import('/docs/repros/page-blocks.mjs');return JSON.stringify(await m.run())})()"
import { prepare } from './page-editing.mjs';
import {
  PAGE_BLOCKS_FIXTURE,
  PAGE_BLOCKS_PROBES,
  PAGE_TABLES_FIXTURE,
  PAGE_TABLES_PROBES,
} from './page-blocks-fixture.ts';

function content(root = document) {
  for (const element of root.querySelectorAll('*')) {
    if (element.classList.contains('write-editor')) return element;
    if (element.shadowRoot) {
      const found = content(element.shadowRoot);
      if (found) return found;
    }
  }
}

// Dark mode: `bunx agent-browser --session <s> set media dark` before running.
export const run = () => measure(PAGE_BLOCKS_FIXTURE, PAGE_BLOCKS_PROBES);
export const runTables = () => measure(PAGE_TABLES_FIXTURE, PAGE_TABLES_PROBES);

async function measure(fixture, probes) {
  await prepare(fixture);
  const { getAllInstanceWindows } = await import('/sdk/system/windows/mount.ts');
  getAllInstanceWindows('page')[0].move(120, 40, 720, 1000);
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
    out[probe] = [+(rect.left - box.left).toFixed(2), +(rect.top + rect.height / 2 - box.top).toFixed(2)];
  }
  return out;
}
