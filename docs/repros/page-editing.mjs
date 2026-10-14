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

// ── File drops (docs/repros/page-file-drop-browser.ts) ──

/** Seeds /Home/Documents/Drop with a 48×32 PNG and a text file, opens it in
 *  Filer beside the page, and returns where the PNG's tile is. */
export async function prepareDrop() {
  const files = await import('/sdk/system/files.ts');
  const apps = await import('/sdk/system/apps.ts');
  const { PAGE_DROP_PNG, PAGE_DROP_TEXT } = await import('/docs/repros/page-drop-fixture.ts');
  const png = new Blob([Uint8Array.from(atob(PAGE_DROP_PNG), (c) => c.charCodeAt(0))], {
    type: 'image/png',
  });
  if (!(await files.stat('/Home/Documents/Drop'))) await files.mkdir('/Home/Documents/Drop');
  await files.writeBlob('/Home/Documents/Drop/dot.png', png);
  await files.writeText('/Home/Documents/Drop/notes.txt', PAGE_DROP_TEXT);
  await apps.quitApp('filer');
  const filer = await (await import('/apps/filer/filer-window.ts')).openFiler('/Home/Documents/Drop');
  page.win.move(20, 60, 600, 480);
  filer.move(640, 60, 660, 420);
  await new Promise((resolve) => setTimeout(resolve, 800));
  return { png: tile('dot.png'), text: tile('notes.txt') };
}

function tile(name, root = document) {
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) {
      const found = tile(name, element.shadowRoot);
      if (found) return found;
    }
    if (element.children.length === 0 && element.textContent === name) {
      const rect = element.getBoundingClientRect();
      if (rect.width) return { x: rect.left + rect.width / 2, y: rect.top - 14 };
    }
  }
  return null;
}

/** The client point at the middle of the first element showing `text`
 *  (shadow roots included), or null. */
export function textPoint(text, root = document) {
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) {
      const found = textPoint(text, element.shadowRoot);
      if (found) return found;
    }
    if (element.children.length === 0 && element.textContent?.trim() === text) {
      const rect = element.getBoundingClientRect();
      if (rect.width && rect.height)
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
  }
  return null;
}
