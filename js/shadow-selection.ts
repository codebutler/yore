// Selection helpers for contenteditable content that may live inside a
// window's shadow root.
//
// document.getSelection() does NOT reach into shadow trees the same way
// across engines: Chromium implements ShadowRoot.getSelection() (ranges are
// scoped to the shadow), while Safari/Firefox share document.getSelection()
// and expose shadow-spanning ranges only through Selection.getComposedRanges().
// On those engines `document.getSelection().anchorNode` for a selection
// inside a shadow comes back as the shadow host (or null), so the old
// `editor.contains(sel.anchorNode)` pattern silently fails. These helpers
// paper over the difference.
//
//   const sel = editorSelection(root);             // the right Selection
//   const saved = savedRangeWithin(root, editor);  // live Range | null
//   restoreRange(root, saved);                      // re-select it
//
// `root` is the editor's root node — a ShadowRoot for isolated windows
// (win.$root) or `document` for light-DOM contexts. Passing `document`
// makes these behave exactly like the pre-isolation getSelection() code.

// `root` is either the real `document` (light-DOM contexts) or a window's
// shadow root (isolated windows) — the two node kinds these helpers accept.
type SelectionRoot = Document | ShadowRoot;

// The Selection object that owns the editor's ranges. Chromium scopes it to
// the shadow root; everywhere else the document selection is shared.
//
// ShadowRoot.getSelection() is a Chromium-only extension, not part of the
// standard DOM lib types (only Document declares getSelection) — the cast
// below narrows just that branch to describe the runtime-only method.
export function editorSelection(root: SelectionRoot) {
  const rootGetSel =
    root instanceof ShadowRoot
      ? (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection
      : root.getSelection;
  if (typeof rootGetSel === "function") return rootGetSel.call(root);
  return document.getSelection();
}

// Live Range whose boundary points sit inside `container`, or null when the
// selection is empty or outside it. Tries the directly-addressable path
// first (Chromium shadow selection + plain document selection), then the
// standard getComposedRanges() path (Safari/Firefox shadow selections).
export function savedRangeWithin(root: SelectionRoot, container: HTMLElement) {
  const sel = editorSelection(root);
  if (!sel) return null;

  if (sel.rangeCount > 0) {
    const r = sel.getRangeAt(0);
    // anchorNode is reliable here when the Selection is shadow-scoped
    // (Chromium ShadowRoot.getSelection) or when there's no shadow at all.
    if (!container || container.contains(r.commonAncestorContainer)) {
      return r.cloneRange();
    }
  }

  // Cross-engine path: getComposedRanges pierces the shadow boundary and
  // returns StaticRanges; rebuild a live Range from the first one.
  if (typeof sel.getComposedRanges === "function") {
    let composed;
    try {
      // shadowRoots only accepts actual ShadowRoots — a plain `document`
      // root has no shadow boundary to cross, so pass none for it.
      composed = sel.getComposedRanges(root instanceof ShadowRoot ? { shadowRoots: [root] } : {});
    } catch {
      composed = null;
    }
    if (composed && composed.length) {
      const sr = composed[0];
      if (!container || (sr.startContainer && container.contains(sr.startContainer))) {
        try {
          const live = document.createRange();
          live.setStart(sr.startContainer, sr.startOffset);
          live.setEnd(sr.endContainer, sr.endOffset);
          return live;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// Re-select a previously saved range. No-op for a null/detached range.
export function restoreRange(root: SelectionRoot, range: Range | null) {
  if (!range) return;
  const sel = editorSelection(root);
  if (!sel) return;
  try {
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    /* range nodes may have been replaced by an edit */
  }
}

// True when the current selection sits inside `container`. Cross-engine
// replacement for `editor.contains(getSelection().anchorNode)`.
export function selectionInside(root: SelectionRoot, container: HTMLDivElement) {
  return savedRangeWithin(root, container) != null;
}
