// scribe/dom-host.js — DOM-side wiring for the Scribe toolkit view: the
// CodeMirror mount (same recipe as weave's dom-host.js) plus the window
// mount itself. Scribe is a multi-window, file-backed, document-window app
// (instanceKey per inode, `document:` opt-in, openFile) — none of which
// `toolkitApp` (js/gui-app.ts) supports, so this module builds the
// `WindowChrome` by hand via `windowChrome()`, the same escape hatch
// toolkitApp itself is built on. This is the ONE place scribe touches real
// DOM (a plain .js file — outside the no-DOM gate); index.ts/view.ts/store.ts
// stay DOM-free.

import { mountWindow } from "../../app-mount.js";
import { windowChrome } from "../../gui-app.ts";
import { createCodeEditor } from "../../code-editor.js";

/**
 * Mount a Scribe window. `manifest` is the mountWindow manifest plus one
 * extra field, `onInstance(win, view)` — called synchronously once the
 * toolkit view is built, so the caller can stash its per-window entry (e.g.
 * `win._instance = entry`) before the window becomes interactive.
 * `buildView(chrome)` builds the toolkit view and returns its handle.
 *
 * @param {any} manifest
 * @param {(chrome: import("../../../sdk/gui/toolkit.ts").WindowChrome) => any} buildView
 * @returns {Promise<any>}
 */
export async function mountScribeWindow(manifest, buildView) {
  const { onInstance, ...rest } = manifest;
  return mountWindow({
    ...rest,
    body: () => {
      const mount = document.createElement("div");
      mount.className = "tk-mount";
      mount.style.cssText = "width:100%;height:100%;min-width:0;min-height:0;";
      return mount;
    },
    setup(win, root) {
      const mount = root.querySelector(".tk-mount");
      const chrome = windowChrome(win, mount);
      const view = buildView(chrome);
      onInstance(win, view);
    },
  });
}

/**
 * Mount CodeMirror into the editor host, wired for Wren source. `onLineCol`
 * receives a ready-to-display "Line N, Col M" string on every selection
 * change (keeps CodeMirror's `EditorView.state` internals out of view.ts).
 *
 * @param {any} hostEl
 * @param {{
 *   doc: string,
 *   readOnly: boolean,
 *   onChange: (value: string) => void,
 *   onUserEdit: () => void,
 *   onLineCol: (text: string) => void,
 * }} opts
 */
export function mountEditor(hostEl, { doc, readOnly, onChange, onUserEdit, onLineCol }) {
  const editor = createCodeEditor({
    parent: hostEl,
    doc,
    language: "wren",
    readOnly,
    onChange,
    onUserEdit,
    onSelectionChange: () => {
      const state = editor.view.state;
      const sel = state.selection.main;
      const line = state.doc.lineAt(sel.head);
      onLineCol(`Line ${line.number}, Col ${sel.head - line.from + 1}`);
    },
  });
  return {
    ...editor,
    // Insert a Dictionary-supplied snippet at the end of the doc, on its own
    // line, caret placed at `cursorOffset` inside it (or the end when null)
    // — same recipe the classic's `insertAtCursor` used, now driven through
    // CodeMirror's own `view.dispatch` instead of view.ts touching it.
    insertSnippet(text, cursorOffset) {
      const view = editor.view;
      const docEnd = view.state.doc.length;
      const lastChar = docEnd === 0 ? "\n" : view.state.doc.sliceString(docEnd - 1, docEnd);
      const prefix = lastChar === "\n" ? "" : "\n";
      const insert = prefix + text + "\n";
      const cursorAt =
        cursorOffset != null
          ? docEnd + prefix.length + cursorOffset
          : docEnd + prefix.length + text.length;
      view.dispatch({
        changes: { from: docEnd, insert },
        selection: { anchor: cursorAt, head: cursorAt },
      });
      view.focus();
    },
  };
}
