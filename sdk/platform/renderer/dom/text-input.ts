// Browser DOM realization of the shared plain-text field contract.
import { keySampleFrom } from "./dom.ts";
import { supportsTextSelection } from "../../text-selection.ts";
import type { Dispose, KeySample } from "../../input.ts";
import type {
  CompositionSample,
  InputSample,
  TextField,
  TextRange,
  TextSelection,
} from "../../text-input.ts";

/** Build a `TextField` over `el` — see `TextField` for the contract. `el`
 *  must wrap a native `<input>` or `<textarea>`. */
export function attachTextField(el: HTMLElement): TextField {
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
    throw new Error("attachTextField requires an input or textarea");
  }
  const node = el;

  // Composition state is tracked here, once, for the field's lifetime — both
  // `isComposing()` and nothing else; the per-event `composing` flags come off
  // the events themselves (`isComposing` on InputEvent/KeyboardEvent).
  let composing = false;
  const onCompStart = () => {
    composing = true;
  };
  const onCompEnd = () => {
    composing = false;
  };
  node.addEventListener("compositionstart", onCompStart);
  node.addEventListener("compositionend", onCompEnd);

  return {
    value(): string {
      return node.value;
    },
    setValue(s: string): void {
      node.value = s;
    },
    notifyInput(): void {
      node.dispatchEvent(new Event("input", { bubbles: true }));
    },

    selection(): TextSelection | null {
      const start = node.selectionStart;
      const end = node.selectionEnd;
      if (start === null || end === null) return null;
      const dir = node.selectionDirection;
      return { from: start, to: end, direction: dir === null ? "none" : dir };
    },
    select(r: TextRange): void {
      if (supportsTextSelection(node.type)) node.setSelectionRange(r.from, r.to);
    },
    selectAll(): void {
      if (supportsTextSelection(node.type)) node.select();
    },

    focus(): void {
      node.focus();
    },
    blur(): void {
      node.blur();
    },
    isComposing(): boolean {
      return composing;
    },
    // Attribute toggles, matching `HTMLElement.setDisabled`/`setReadOnly` — for these
    // two the content attribute and the live property stay in sync, and the
    // attribute form keeps CSS `:disabled`/`[readonly]` selectors honest.
    setDisabled(on: boolean): void {
      if (on) node.setAttribute("disabled", "");
      else node.removeAttribute("disabled");
    },
    setReadOnly(on: boolean): void {
      if (on) node.setAttribute("readonly", "");
      else node.removeAttribute("readonly");
    },

    onInput(fn: (s: InputSample) => void): Dispose {
      const listener = (e: Event) => {
        // Usually an `InputEvent`, but a PROGRAMMATIC `programmatic input notification()`
        // dispatches a bare `Event("input")` — read the InputEvent fields
        // defensively so a synthetic notification flattens to
        // `{ inputType: "", data: null, composing: false }`.
        const ie: Partial<InputEvent> = e;
        fn({
          inputType: typeof ie.inputType === "string" ? ie.inputType : "",
          data: typeof ie.data === "string" ? ie.data : null,
          composing: ie.isComposing === true,
        });
      };
      node.addEventListener("input", listener);
      return () => {
        node.removeEventListener("input", listener);
      };
    },
    onComposition(fn: (s: CompositionSample) => void): Dispose {
      const make = (phase: CompositionSample["phase"]) => (e: Event) => {
        fn({ phase, data: (e as CompositionEvent).data });
      };
      const start = make("start");
      const update = make("update");
      const end = make("end");
      node.addEventListener("compositionstart", start);
      node.addEventListener("compositionupdate", update);
      node.addEventListener("compositionend", end);
      return () => {
        node.removeEventListener("compositionstart", start);
        node.removeEventListener("compositionupdate", update);
        node.removeEventListener("compositionend", end);
      };
    },
    onKeys(fn: (k: KeySample) => void): Dispose {
      const down = (e: Event) => {
        fn(keySampleFrom(e as KeyboardEvent, "down"));
      };
      const up = (e: Event) => {
        fn(keySampleFrom(e as KeyboardEvent, "up"));
      };
      node.addEventListener("keydown", down);
      node.addEventListener("keyup", up);
      return () => {
        node.removeEventListener("keydown", down);
        node.removeEventListener("keyup", up);
      };
    },
    onBlur(fn: () => void): Dispose {
      const listener = () => {
        fn();
      };
      node.addEventListener("blur", listener);
      return () => {
        node.removeEventListener("blur", listener);
      };
    },

    dispose(): void {
      node.removeEventListener("compositionstart", onCompStart);
      node.removeEventListener("compositionend", onCompEnd);
    },
  };
}

// ── the contenteditable flavor (#627 Phase 5 stage 4 — Sheet's cell editor) ──
//
// A `contenteditable` element has no `value`/`selectionStart`: its value is
// its text content and its caret is a `Range` in the document's (or the shadow
// root's) `Selection`. Both are mapped HERE, so a program still only ever sees
// a string and integer offsets — Decision 2's rule holds for this flavor too.
//
// The offset space is the concatenation of the host's text nodes in document
// order, indexed in UTF-16 code units — i.e. exactly `value().length` and what
// `String.prototype.slice` indexes. A single-line cell editor normally holds
// ONE text node; the walk exists because a browser may split it (an IME
// commit, a paste) without telling anyone.

/** The `Selection` that owns ranges inside `root`. Chromium scopes selections
 *  to the shadow root (`ShadowRoot.getSelection()`, a non-standard extension
 *  the DOM lib doesn't declare); everywhere else the document selection is
 *  shared. Same branch `js/shadow-selection.ts` carries today, one layer down
 *  (that module is deleted in stage 7). */
function rootSelection(root: Document | ShadowRoot): Selection | null {
  const getSel =
    root instanceof ShadowRoot
      ? (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection
      : root.getSelection.bind(root);
  if (typeof getSel === "function") return getSel.call(root);
  return document.getSelection();
}

function textNodesOf(host: Node): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
  let n = walker.nextNode();
  while (n) {
    out.push(n as Text);
    n = walker.nextNode();
  }
  return out;
}

/** (node, nodeOffset) → flat offset, or null when the point is outside `host`.
 *  Measured as the TEXT LENGTH of everything in the host before the point —
 *  which is the same space `value()` (the host's `textContent`) indexes, and
 *  handles a boundary point on the host itself (where `nodeOffset` counts
 *  CHILD NODES, not characters) without a special case. */
function pointToOffset(host: HTMLElement, node: Node, nodeOffset: number): number | null {
  if (!host.contains(node)) return null;
  try {
    const r = document.createRange();
    r.selectNodeContents(host);
    r.setEnd(node, nodeOffset);
    return r.toString().length;
  } catch {
    return null;
  }
}

/** flat offset → (node, nodeOffset), clamped to the host's text. Falls back to
 *  the host itself when it holds no text node at all (an empty cell). */
function offsetToPoint(host: HTMLElement, offset: number): { node: Node; offset: number } {
  const nodes = textNodesOf(host);
  if (!nodes.length) return { node: host, offset: 0 };
  let remaining = Math.max(0, offset);
  for (const t of nodes) {
    if (remaining <= t.data.length) return { node: t, offset: remaining };
    remaining -= t.data.length;
  }
  const last = nodes[nodes.length - 1];
  if (!last) throw new Error("Text node collection was unexpectedly empty");
  return { node: last, offset: last.data.length };
}

/** Build a `TextField` over a `contenteditable` host — the same contract as
 *  `attachTextField`, for the one plain-text case that is not a native control
 *  (Sheet edits a cell in place, inside the grid's own `<span>`, so the cell's
 *  padding/alignment/font keep painting while it is edited).
 *
 *  The factory does NOT flip `contenteditable` itself: the caller opens the
 *  editor with `setReadOnly(false)` and closes it with `setReadOnly(true)`, so
 *  the element's editability is explicit at the call site rather than a side
 *  effect of attaching. */
export function attachEditableText(node: HTMLElement): TextField {
  const root = node.getRootNode() as Document | ShadowRoot;

  let composing = false;
  const onCompStart = () => {
    composing = true;
  };
  const onCompEnd = () => {
    composing = false;
  };
  node.addEventListener("compositionstart", onCompStart);
  node.addEventListener("compositionend", onCompEnd);

  /** The live range whose boundary points sit inside the host, or null. Tries
   *  the directly-addressable path first (Chromium's shadow-scoped selection
   *  and the plain document selection), then the standard `getComposedRanges`
   *  path (Safari/Firefox shadow selections), then the bare anchor point.
   *
   *  Null here does NOT mean "no caret" — see `selection()`, which resolves a
   *  null to the collapsed-at-zero caret a `contenteditable` always has. */
  const liveRange = (): { start: number; end: number; backward: boolean } | null => {
    const sel = rootSelection(root);
    if (!sel) return null;
    if (sel.rangeCount > 0) {
      const r = sel.getRangeAt(0);
      if (node.contains(r.commonAncestorContainer)) {
        const start = pointToOffset(node, r.startContainer, r.startOffset);
        const end = pointToOffset(node, r.endContainer, r.endOffset);
        if (start === null || end === null) return null;
        const anchor =
          sel.anchorNode && node.contains(sel.anchorNode)
            ? pointToOffset(node, sel.anchorNode, sel.anchorOffset)
            : null;
        return { start, end, backward: anchor !== null && anchor > start };
      }
    }
    if (typeof sel.getComposedRanges === "function") {
      let composed: readonly StaticRange[] | null = null;
      try {
        composed = sel.getComposedRanges(root instanceof ShadowRoot ? { shadowRoots: [root] } : {});
      } catch {
        composed = null;
      }
      const sr = composed && composed.length ? composed[0] : null;
      if (sr && node.contains(sr.startContainer)) {
        const start = pointToOffset(node, sr.startContainer, sr.startOffset);
        const end = pointToOffset(node, sr.endContainer, sr.endOffset);
        if (start === null || end === null) return null;
        return { start, end, backward: false };
      }
    }
    // No range from either path, but the selection may still carry a bare
    // anchor point inside the host — a caret with no range object. Chromium
    // reports `rangeCount === 0` for a focused, EMPTY `contenteditable` inside
    // a shadow root whose box has no layout (the same host in light DOM
    // reports a real collapsed range), and a browser is free to expose the
    // caret as an anchor without a range in other states too. Derive the
    // collapsed caret from it rather than reporting "no selection".
    if (sel.anchorNode && node.contains(sel.anchorNode)) {
      const at = pointToOffset(node, sel.anchorNode, sel.anchorOffset);
      if (at !== null) return { start: at, end: at, backward: false };
    }
    return null;
  };

  const setRange = (from: number, to: number): void => {
    const sel = rootSelection(root);
    if (!sel) return;
    const a = offsetToPoint(node, Math.min(from, to));
    const b = offsetToPoint(node, Math.max(from, to));
    try {
      const range = document.createRange();
      range.setStart(a.node, a.offset);
      range.setEnd(b.node, b.offset);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch {
      /* the nodes may have been replaced by an edit mid-flight */
    }
  };

  return {
    value(): string {
      return node.textContent;
    },
    setValue(s: string): void {
      node.textContent = s;
    },
    notifyInput(): void {
      node.dispatchEvent(new Event("input", { bubbles: true }));
    },

    /** NEVER null for this flavor — a `contenteditable` always has a caret, so
     *  when the browser exposes no usable range or anchor inside the host the
     *  answer is the collapsed caret at offset 0, not "no selection". (Only
     *  the native-control flavor can genuinely answer null: some `<input>`
     *  types expose no selection API at all.) The nullable return type is
     *  `TextField`'s shared one — a caller holding either flavor still has to
     *  handle it, it just never fires here. */
    selection(): TextSelection | null {
      const r = liveRange();
      if (!r) return { from: 0, to: 0, direction: "none" };
      return {
        from: r.start,
        to: r.end,
        direction: r.start === r.end ? "none" : r.backward ? "backward" : "forward",
      };
    },
    select(r: TextRange): void {
      setRange(r.from, r.to);
    },
    selectAll(): void {
      setRange(0, node.textContent.length);
    },

    focus(): void {
      node.focus();
    },
    blur(): void {
      node.blur();
    },
    isComposing(): boolean {
      return composing;
    },
    // A contenteditable has no `disabled`/`readonly` attribute — both map onto
    // the editability flag itself (see `TextField.setReadOnly`).
    setDisabled(on: boolean): void {
      node.contentEditable = on ? "false" : "true";
    },
    setReadOnly(on: boolean): void {
      node.contentEditable = on ? "false" : "true";
    },

    onInput(fn: (s: InputSample) => void): Dispose {
      const listener = (e: Event) => {
        const ie: Partial<InputEvent> = e;
        fn({
          inputType: typeof ie.inputType === "string" ? ie.inputType : "",
          data: typeof ie.data === "string" ? ie.data : null,
          composing: ie.isComposing === true,
        });
      };
      node.addEventListener("input", listener);
      return () => {
        node.removeEventListener("input", listener);
      };
    },
    onComposition(fn: (s: CompositionSample) => void): Dispose {
      const make = (phase: CompositionSample["phase"]) => (e: Event) => {
        fn({ phase, data: (e as CompositionEvent).data });
      };
      const start = make("start");
      const update = make("update");
      const end = make("end");
      node.addEventListener("compositionstart", start);
      node.addEventListener("compositionupdate", update);
      node.addEventListener("compositionend", end);
      return () => {
        node.removeEventListener("compositionstart", start);
        node.removeEventListener("compositionupdate", update);
        node.removeEventListener("compositionend", end);
      };
    },
    onKeys(fn: (k: KeySample) => void): Dispose {
      const down = (e: Event) => {
        fn(keySampleFrom(e as KeyboardEvent, "down"));
      };
      const up = (e: Event) => {
        fn(keySampleFrom(e as KeyboardEvent, "up"));
      };
      node.addEventListener("keydown", down);
      node.addEventListener("keyup", up);
      return () => {
        node.removeEventListener("keydown", down);
        node.removeEventListener("keyup", up);
      };
    },
    onBlur(fn: () => void): Dispose {
      const listener = () => {
        fn();
      };
      node.addEventListener("blur", listener);
      return () => {
        node.removeEventListener("blur", listener);
      };
    },

    dispose(): void {
      node.removeEventListener("compositionstart", onCompStart);
      node.removeEventListener("compositionend", onCompEnd);
    },
  };
}
