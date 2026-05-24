// Shared folder-view component. Both Filer and the file picker mount
// this to render a directory's contents — icon grid OR list table.
// The module owns selection, marquee, drag/drop, context menus, and
// inline rename. It does NOT own chrome (toolbar / sidebar / status /
// OK button) or persistence (localStorage). Consumers wrap it and
// drive it via the returned handle.
//
//   const view = createFolderView({
//     path:            '/Home',
//     viewMode:        'icons',          // 'icons' | 'list'
//     multi:           false,            // true → range/Cmd select
//     selection:       new Set(),        // initial selection (paths)
//     selectableTypes: null,             // null = all, or ['image']
//     readOnly:        false,            // disable rename + drop-into
//     onOpen:          (entry) => {...}, // dblclick / Enter
//     onSelectionChange: (paths) => {},  // Set<path>
//   });
//   container.appendChild(view.el);
//
// Handle: { el, refresh, navigate, setViewMode, getSelection,
//           setSelection, destroy }.

/**
 * @param {{
 *   path: string,
 *   viewMode?: 'icons' | 'list',
 *   multi?: boolean,
 *   selection?: Set<string> | Iterable<string>,
 *   selectableTypes?: string[] | null,
 *   readOnly?: boolean,
 *   onOpen?: (entry: any) => void,
 *   onSelectionChange?: (paths: Set<string>) => void,
 * }} opts
 */
export function createFolderView(opts) {
  let currentPath = opts.path;
  let mode = opts.viewMode === 'list' ? 'list' : 'icons';
  /** @type {Set<string>} */
  let selectionSet = new Set(opts.selection || []);
  /** @type {string | null} */
  let anchor = null;
  const multi = !!opts.multi;
  const selectableTypes = opts.selectableTypes || null;
  const readOnly = !!opts.readOnly;
  const onOpen = opts.onOpen || (() => {});
  const onSelectionChange = opts.onSelectionChange || (() => {});

  const root = document.createElement('div');
  root.className = 'cb-folder-view';
  root.dataset.viewMode = mode;

  // `render` will become async in Tasks 2-3 when it awaits `vfsList`.
  // At that point every call site here must wrap with `.catch()` and
  // route errors to an in-view error state (see buildIconBody/listErr).
  // Bodies are built in Task 2 (icon) + Task 3 (list).
  function render() {
    while (root.firstChild) root.removeChild(root.firstChild);
    // Placeholder until Tasks 2/3 land.
    const placeholder = document.createElement('div');
    placeholder.textContent = '(folder view placeholder)';
    root.appendChild(placeholder);
  }

  function notifySelection() {
    onSelectionChange(new Set(selectionSet));
  }

  function setViewMode(next) {
    if (next !== 'icons' && next !== 'list') return;
    if (next === mode) return;
    mode = next;
    root.dataset.viewMode = mode;
    render();
  }

  function navigate(path) {
    currentPath = path;
    selectionSet.clear();
    anchor = null;
    notifySelection();
    render();
  }

  function refresh() { render(); }

  function getSelection() {
    return new Set(selectionSet);
  }

  function setSelection(set) {
    selectionSet = new Set(set);
    anchor = null;
    notifySelection();
    render();
  }

  function destroy() {
    // Marquee + autoscroll cleanup happens in Tasks 2/3.
    while (root.firstChild) root.removeChild(root.firstChild);
  }

  render();
  return { el: root, refresh, navigate, setViewMode, getSelection, setSelection, destroy };
}
