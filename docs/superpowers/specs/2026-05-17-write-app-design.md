# Write — retro word processor with WordArt

A simple rich-text editor for the desktop. Bold/italic/underline,
a handful of classic fonts, font size and color, alignment, and one
showstopper feature: **WordArt** — the Word 97 grid of 30 preset
styles that turns plain text into garish SVG.

First entry in a planned "Work" app cluster (see [Roadmap](#roadmap)).

## Goals

- A windowed text editor that opens, edits, and saves `doc` VFS files.
- Rich text: B/I/U, font family, size, color, alignment.
- **WordArt**: insert SVG word-art via a 5×6 picker of classic preset
  styles. Text + style only — no per-instance color or font tweaking.
- Multi-instance like Filer/Notes (one window per open file path).
- Round-trips: closing and re-opening a doc preserves all formatting
  including WordArt instances.

## Non-goals (v1)

- Tables, images, lists, indentation controls beyond alignment.
- Per-paragraph styles, headings, named text styles.
- Spell check, find/replace.
- WordArt color/shape customization after picking a style. (You re-pick.)
- Print / export to PDF.
- Collaborative editing — single user per doc instance like Notes.
- ClipArt insertion. Tracked under Roadmap; lands with the suite.

---

## App registration

New entry in `js/app-registry.js`:

```js
write: {
  label: 'Write',
  kind: 'app',
  category: 'tool',          // sits alongside Notes/Paint/Calculator
  icon: 'px-file-text',      // launcher glyph
  fileIcon: 'px-file-text',  // doc-file glyph
  opens: ['doc'],
  module: () => import('./apps/write/index.js'),
}
```

New VFS file type code: **`doc`**. Body is an HTML string.

Filer's "New ▸ Write Document" creates an empty `doc` (single empty
`<p>`). Double-click any `doc` → Write opens it.

## Files

```
js/apps/write/
  index.js            # show/hide/openFile/isVisible exports, window lifecycle, toolbar wiring
  template.html       # cb-window template (toolbar + editor + status bar)
  wordart.js          # 30-style catalog + dialog + SVG renderer
css/cb-write.css      # @scope (cb-window[app="write"])
```

Multi-instance follows the Notes/Filer pattern: each window keyed by
file path, title set from path, group attribute `group="write"`.

---

## Window layout

```
┌──────────────────────────────────────────────────────────┐
│ [Font ▾] [12▾] B I U  [■▾]  ⇤ ⇔ ⇥   [✨ WordArt]         │  toolbar
├──────────────────────────────────────────────────────────┤
│                                                          │
│   contenteditable body                                   │
│   ── empty state: light placeholder "Start typing…"     │
│                                                          │
├──────────────────────────────────────────────────────────┤
│ 142 words · /Documents/Untitled.doc                      │  status bar
└──────────────────────────────────────────────────────────┘
```

- Toolbar: fixed strip across the top, plain buttons, no chrome.
- Body: scrollable contenteditable div with comfortable line-height.
  Default font Times New Roman 12pt to set the retro tone.
- Status bar: word count + file path.

### Toolbar controls

| Control | Behavior |
|---|---|
| Font family | Dropdown. Times New Roman, Arial, Courier New, Comic Sans MS, Impact, Georgia. Applies to selection (or caret onward). |
| Font size | Dropdown: 8, 10, 12, 14, 18, 24, 36, 48. |
| **B** **I** **U** | Toggle bold/italic/underline on selection. Active state reflects current caret formatting. |
| Color | Native `<input type="color">` styled as a swatch button. |
| Align ⇤ ⇔ ⇥ | Left / center / right on the containing block. |
| Insert WordArt | Opens the WordArt picker dialog. |

Implementation uses `document.execCommand` for the formatting commands
(deprecated but still universally supported, no build step, fits the
project's "vanilla, no framework" constraint). Active-state polling on
`selectionchange`.

---

## Storage

A `doc` VFS entry stores:

```js
{
  type: 'doc',
  creator: 'write',
  name: 'Letter to mom.doc',
  body: '<p>Dear mom…</p><svg class="wordart" …>…</svg>',
}
```

Body is the editor's `innerHTML`. WordArt is embedded inline as an
`<svg class="wordart" data-style="17" data-text="Greetings">…</svg>`
element — fully self-contained, no external references, round-trips
through save/load like any other DOM.

### Sanitization

On load, before assigning to `innerHTML`:

- Allowlist tags: `p, div, span, br, b, i, u, strong, em, font, svg,
  text, textPath, defs, linearGradient, radialGradient, stop, filter,
  feGaussianBlur, feOffset, feMerge, feMergeNode, feColorMatrix, path,
  g`.
- Allowlist attributes: standard text attrs + `style, class, data-*`
  on root, plus SVG-needed attributes inside `<svg class="wordart">`.
- Strip `<script>`, event handlers (`on*`), `javascript:` URLs.

This guards against a malicious `doc` synced from a peer. Lightweight
hand-rolled allowlist parser — no DOMPurify dependency.

### Autosave

Same pattern as Notes: debounced (~400ms) write of `innerHTML` back to
the VFS entry on every edit. No explicit Save button.

### Read-only banner

Reuse the Notes pattern: if the file resolves to a remote peer's VFS,
show the "Read only — this file lives on another machine." banner and
disable the toolbar.

---

## WordArt

The marquee feature. A picker dialog and an inline SVG renderer.

### Picker dialog

Triggered by the toolbar button. Uses `js/dialog.js`.

```
┌─ Insert WordArt ─────────────────────────────┐
│  Your Text Here_________________________     │
│                                              │
│  ┌──┬──┬──┬──┬──┬──┐                         │
│  │ 1│ 2│ 3│ 4│ 5│ 6│                         │
│  ├──┼──┼──┼──┼──┼──┤                         │
│  │ 7│ 8│ 9│10│11│12│   (each tile = live    │
│  ├──┼──┼──┼──┼──┼──┤    preview of the      │
│  │13│14│15│16│17│18│    style applied to    │
│  ├──┼──┼──┼──┼──┼──┤    the typed text)     │
│  │19│20│21│22│23│24│                         │
│  ├──┼──┼──┼──┼──┼──┤                         │
│  │25│26│27│28│29│30│                         │
│  └──┴──┴──┴──┴──┴──┘                         │
│                                              │
│                  [ Cancel ]  [ OK ]          │
└──────────────────────────────────────────────┘
```

- Text input at the top. Tile previews re-render live as the user types.
- Tiles are mini SVGs (one per preset), rendered with the user's text
  (or "WordArt" placeholder if empty). Click selects (highlighted
  border); OK inserts; double-click also inserts.
- When invoked on an existing WordArt element (click the SVG → toolbar
  button or context-menu "Edit WordArt"), the dialog opens pre-populated
  with that element's text and style; OK replaces in place.

### Style catalog

Thirty presets in `js/apps/write/wordart.js`, modeled on the Word 97
grid. Each preset is:

```js
{
  id: 17,
  name: 'arch-up-gradient',
  render: (text) => SVGElement,  // builds the SVG for a given text
}
```

Five families × six variations:

1. **Solid** (1–6): plain fill colors with thin outline — red, blue,
   purple, green, gold, black.
2. **Gradient** (7–12): vertical, horizontal, and diagonal gradients —
   gold→orange, blue→cyan, red→pink, green→yellow, purple→pink,
   rainbow.
3. **Outline + shadow** (13–18): white-fill text with thick colored
   outline and drop shadow.
4. **3D extrude** (19–24): layered text offset behind the front face
   for the "thickness" effect, plus skew/perspective transforms.
5. **Curved / warped** (25–30): SVG `textPath` along arch-up,
   arch-down, wave, circle, and slant paths.

Each preset's `render(text)` returns a complete self-contained SVG
element. Width is computed from text length; height fixed per preset
family (e.g. arched ones taller than flat ones). The SVG's `viewBox`
makes it scale cleanly when resized.

### Inserted element

```html
<svg class="wordart"
     data-style="17"
     data-text="Greetings"
     viewBox="0 0 320 80"
     width="320" height="80"
     style="display: inline-block; cursor: pointer;">
  …style-specific defs and shapes…
</svg>
```

- `data-style` and `data-text` are the source of truth — `render()` can
  rebuild the SVG from these two alone. Lets us regenerate on edit, and
  the rest of the SVG markup is essentially derived.
- `display: inline-block` so it flows with text in the contenteditable.
- Click → outline + show resize handle in corner. Drag corner → scale
  `width`/`height` proportionally. Double-click → reopen dialog.
- Backspace/Delete with the element selected removes it.

### Editor interactions

`contenteditable` and SVG don't always play nicely. Key concerns:

- **Caret around the SVG**: add a zero-width space sentinel `&#8203;`
  before and after on insert so the caret can land on either side. The
  editor's word-count and serialization ignore these.
- **Selecting the SVG as a unit**: SVGs inside contenteditable are
  treated as atomic by browsers — clicking selects via DOM Range. Apply
  a visible outline via `.wordart.selected` class managed on click.
- **Resize**: a single bottom-right square handle (positioned via CSS,
  not a real DOM child of the SVG — would interfere). Pointer-down on
  handle → drag updates `width`/`height` attributes.

---

## CSS

`css/cb-write.css`:

```css
@scope (cb-window[app="write"]) {
  .write-body { display: flex; flex-direction: column; height: 100%; }
  .write-toolbar { /* horizontal strip, button group styling */ }
  .write-editor {
    flex: 1; overflow-y: auto; padding: 12px;
    font-family: 'Times New Roman', serif; font-size: 12pt;
  }
  .write-status { /* thin bottom strip */ }
  .wordart { display: inline-block; vertical-align: middle; }
  .wordart.selected { outline: 1px dashed #4a90e2; }
  .wordart-handle { /* corner resize square */ }
}

/* Global-by-design: WordArt picker dialog is appended to body,
   not inside the Write window, so lives outside the @scope. */
.wordart-picker { /* … */ }
.wordart-tile { /* … */ }
```

---

## Lifecycle

```
launchApp('write')           filer dblclick on a .doc
    │                            │
    └────── openFile(entry) ─────┘
                  │
                  ▼
       mountApp({ app: 'write', title: path,
                  group: 'write', body: loadTemplate(...) })
                  │
                  ▼
    bindToolbar()  loadDocBody(entry.body)  attachEditorListeners()
                  │
                  ▼
       contenteditable.input → debounce → vfs.update(entry.id, { body })
       wordart click       → select / show handle
       wordart dblclick    → openPicker(existing) → replace on OK
       toolbar button      → execCommand(...)
```

Close: same as Notes — flush pending autosave, dismount window.

---

## Error handling

Conservative — this is local data, not a network protocol.

- **Malformed `doc` body** on load → log to console, replace with empty
  `<p>` and a small banner "This document was corrupted and reset."
- **Remote VFS read-only** → reuse Notes banner pattern, disable toolbar.
- **WordArt with unknown style id** (style catalog changes) → render
  with a fallback "[unknown wordart style]" placeholder + the original
  `data-text`, so the doc isn't silently broken.

---

## Testing

Visual via Playwright per project conventions.

Scenarios to verify by hand:

- Open Filer, create new `doc`, double-click → Write opens empty.
- Type, format with each toolbar control → live applies, autosave
  fires.
- Insert WordArt → picker opens, previews render with typed text →
  pick style 17 → SVG inserts at caret.
- Click WordArt → selection outline. Drag corner → resizes.
  Double-click → picker reopens pre-filled. Backspace → removes.
- Close window, reopen file → all formatting + WordArt preserved
  exactly.
- Open the same file on a peer (read-only) → banner shows, toolbar
  disabled.

---

## Roadmap (out of scope for this spec)

The "Work" cluster lands one app at a time. Following Write:

| App | Filetype | Why |
|---|---|---|
| **Cells** | `.cells` | Tiny spreadsheet with basic formulas. Chart button. |
| **Slides** | `.slides` | Slide thumbnail strip + canvas + Present (F5). |
| **ClipArt** | n/a | Shared SVG library, drag-to-insert into Write/Slides. Hand-drawn pieces + curated OpenClipart subset. |
| **Stack** | `.stack` | HyperCard-style fielded record cards. |
| **Schedule** | `.day` | Day/week planner grid. |
| **Org Chart** | `.org` | Boxes-and-arrows hierarchy editor. |

Core trio that makes the suite feel real: **Write → Cells → Slides**.
ClipArt earns its keep once at least two of the three exist.
