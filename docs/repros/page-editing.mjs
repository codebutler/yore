// Page-context half of the editing journey (docs/repros/page-editing-browser.ts
// drives it over raw CDP; scripts/native/page-editing-gpu.test.ts is the same
// journey on the Skia renderer). Browser-driver evidence, not physical HID/IME.
let page;

export async function prepare(body) {
  const apps = await import('/sdk/system/apps.ts');
  const files = await import('/sdk/system/files.ts');
  const { getAllInstanceWindows } = await import('/sdk/system/windows/mount.ts');
  const { getWindowInstance } = await import('/sdk/system/windows/internal/window-instance.ts');
  const { pageWindowInstanceKey } = await import('/apps/page/driver.ts');
  await apps.quitApp('page');
  const path = '/Home/Documents/Editing.page';
  const record = await files.write(path, { type: 'page', creator: 'page', body });
  await (await apps.loadAppModule('page')).openFile({ path });
  page = getAllInstanceWindows('page')
    .map((win) => getWindowInstance(win, pageWindowInstanceKey))
    .find((entry) => entry?.id === record.id);
  if (!page) throw new Error('Missing Page fixture owner');
  page.win.move(120, 80, 720, 540);
  await page.surface.checkpointHtml();
  return true;
}

function content(root = document) {
  for (const element of root.querySelectorAll('*')) {
    if (element.classList.contains('write-editor')) return element;
    if (element.shadowRoot) {
      const found = content(element.shadowRoot);
      if (found) return found;
    }
  }
}

/** The client point of an offset in the text of the `block`th block. */
export function point(block, offset) {
  const editor = content();
  if (!editor) throw new Error('Missing rich projection');
  const node = editor.children[block];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let text = walker.nextNode();
  while (text && offset > text.data.length) {
    offset -= text.data.length;
    text = walker.nextNode();
  }
  const range = document.createRange();
  range.setStart(text, offset);
  range.collapse(true);
  const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
  return { x: rect.left + 1, y: rect.top + rect.height / 2 };
}

export async function read() {
  return {
    html: await page.surface.checkpointHtml(),
    selected: page.surface.selectedText(),
  };
}
