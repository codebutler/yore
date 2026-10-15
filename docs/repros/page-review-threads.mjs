// Run in the desktop page with the repository-pinned agent-browser
// (?user=X&saver=0&welcome=0). Reproduces the three PR #1482 review findings
// against Page's shared rich editor:
//   open(html)   opens Page on a document and focuses the input receiver;
//   state()      reads the document, selection and shared history depth;
//   key(k, mods) dispatches a keydown on the focused receiver (bubbling and
//                composed, as a real key's does) and reports defaultPrevented;
//   menu(p, o)   right-clicks paragraph p at text offset o and returns what
//                the context-menu sample saw (editable, selection, text).
// open(), state(), instrument() and selectRange() are renderer-neutral; the
// native half is scripts/native/page-repros-gpu.test.ts.
let page;
const deep = (root = document) => {
  let active = root.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
};
function editor(root = document) {
  for (const element of root.querySelectorAll('*')) {
    if (element.classList.contains('write-editor')) return element;
    if (element.shadowRoot) {
      const found = editor(element.shadowRoot);
      if (found) return found;
    }
  }
}

export async function open(html) {
  const apps = await import('../../sdk/system/apps.ts');
  const files = await import('../../sdk/system/files.ts');
  const { getAllInstanceWindows } = await import('../../sdk/system/windows/mount.ts');
  const { getWindowInstance } = await import('../../sdk/system/windows/internal/window-instance.ts');
  const { pageWindowInstanceKey } = await import('../../apps/page/driver.ts');
  await apps.quitApp('page');
  const path = '/Home/Documents/Review threads';
  const record = await files.write(path, { type: 'page', creator: 'page', body: html });
  await (await apps.loadAppModule('page')).openFile({ path });
  page = getAllInstanceWindows('page')
    .map((win) => getWindowInstance(win, pageWindowInstanceKey))
    .find((entry) => entry?.id === record.id);
  if (!page) throw new Error('Missing Page fixture owner');
  page.surface.focus();
  await page.surface.checkpointHtml();
  return state();
}

export async function state() {
  await page.surface.checkpointHtml();
  const history = page.surface.history();
  return {
    html: page.surface.getHtml(),
    selection: page.surface.selection(),
    undo: history.undo.length,
    redo: history.redo.length,
    ...(typeof document === 'undefined' ? {} : { focused: deep()?.tagName }),
  };
}

export function key(k, mods = {}) {
  const target = deep();
  const event = new KeyboardEvent('keydown', {
    key: k,
    code: `Key${k.toUpperCase()}`,
    ctrlKey: !!mods.ctrl,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
    bubbles: true,
    composed: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return { target: target.tagName, prevented: event.defaultPrevented };
}

export function point(paragraph, offset) {
  const range = document.createRange();
  range.setStart(editor().querySelectorAll('p')[paragraph].firstChild, offset);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  return { x: rect.left + 1, y: rect.top + rect.height / 2 };
}

/** Count both undo routes: Page's window history (`historyAction`) and every
 *  history command the shared owner executes. */
let counts = null;
export function instrument() {
  counts = { pageHistory: 0 };
  const action = page.surface.historyAction.bind(page.surface);
  page.surface.historyAction = (kind) => {
    counts.pageHistory++;
    return action(kind);
  };
  return counts;
}

/** The counts `instrument()` keeps (a value, so a CDP caller can read it). */
export function instrumented() {
  return { ...counts };
}

/** Select a range through Page's surface and wait for the shared receipt. */
export async function selectRange(from, to) {
  page.surface.select({ from, to });
  return state();
}
