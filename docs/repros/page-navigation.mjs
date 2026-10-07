// Run with the repository-pinned agent-browser in an isolated user profile.
// prepare(); keyboard Shift+ArrowDown; inspect(). Pointer endpoints come from
// point(paragraph, offset), followed by agent-browser mouse move/down/up.
// This is browser-driver evidence, not physical HID or operating-system IME.
const original = '<p>first line</p><p>second line</p><p>third line</p>';
let page;

export async function prepare() {
  const apps = await import('/sdk/system/apps.ts');
  const files = await import('/sdk/system/files.ts');
  const { getAllInstanceWindows } = await import('/sdk/system/windows/mount.ts');
  const { getWindowInstance } = await import('/sdk/system/windows/internal/window-instance.ts');
  const { pageWindowInstanceKey } = await import('/apps/page/driver.ts');
  await apps.quitApp('page');
  const path = '/Home/Documents/Rich navigation verification';
  const record = await files.write(path, { type: 'page', creator: 'page', body: original });
  await (await apps.loadAppModule('page')).openFile({ path });
  page = getAllInstanceWindows('page')
    .map(win => getWindowInstance(win, pageWindowInstanceKey))
    .find(entry => entry?.id === record.id);
  if (!page) throw new Error('Missing Page fixture owner');
  page.surface.select({ from: 2, to: 2 });
  page.surface.focus();
  await page.surface.checkpointHtml();
  return { id: record.id, selection: page.surface.selection() };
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

export function point(paragraph, offset) {
  const editor = content();
  if (!editor) throw new Error('Missing rich projection');
  const range = document.createRange();
  range.setStart(editor.querySelectorAll('p')[paragraph].firstChild, offset);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  return { x: rect.left, y: rect.top + rect.height / 2 };
}

export async function inspect() {
  await page.surface.checkpointHtml();
  const editor = content();
  const history = page.surface.history();
  const result = {
    selection: page.surface.selection(),
    selected: page.surface.selectedText(),
    unchanged: page.surface.getHtml() === original,
    noHistory: history.undo.length === 0 && history.redo.length === 0,
    inertProjection: editor?.getAttribute('contenteditable') === 'false',
    receiverFocused: editor?.getRootNode().activeElement?.getAttribute('aria-label') === 'Rich text input',
  };
  if (!result.unchanged || !result.noHistory || !result.inertProjection || !result.receiverFocused)
    throw new Error(`Navigation changed editing ownership: ${JSON.stringify(result)}`);
  return result;
}
