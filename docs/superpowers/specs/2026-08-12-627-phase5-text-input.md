# #627 Phase 5: text input / selection / rich text platform primitive

Design doc for the Phase 5 leg of epic #627 (ticket #862). Reviewed by Eric
before any phase code lands (epic decision 4, review-before-code —
**numbering note:** #627 has since pinned the numbering: decision **4** is
review-before-code, and decision **7** is execution ("fleet mega-push per
layer, one PR per phase", with in-commit ledger flips) — the rule this doc's
staged-execution section explicitly overrides. Earlier copies of this header
cited decision 7, or hedged as "4 + 7", for the review requirement; that was
citation drift, now corrected). Predecessors:
`2026-07-22-627-phase3-capability-hosts.md` (the approved capability-host
worked example) and `2026-08-11-627-phase4-card-engine.md` (the widget-family
worked example, whose port shipped byte-identical across five scenes).

## Decisions — approved; this plan is live

The questions this doc originally posed have been ruled on. What follows is a
**settled plan, not a menu**. An implementer should build the shape below and
treat a departure from it as a design amendment raised before code — the
"Where I am not confident" section at the end already names the one place a
principled amendment is anticipated.

**Approved by the repo owner:**

1. **Positions are integer offsets into a platform-defined text space — not an
   opaque selection token** (Decision 2). The token was rejected for the reason
   this doc gives and that reason stands as the settled rationale: *it is a
   `Range` wearing a number*, and it buys nothing back — find-matching, Slide's
   run serialization, and every future "where" question would still have to
   come back below the boundary. The two properties that make offsets safe
   rather than aspirational are load-bearing and must survive implementation:
   **the offset space is never required to agree with the HTML string** (the
   program must never index serialized markup with an offset), and
   **`format()` operates on the live selection**, so offsets are only ever used
   across an async gap in which no edit happens.
2. **Eight staged PRs, not one.** This **overrides epic decision 7** ("one PR
   ships a phase" — the fleet-execution rule, as #627 has since pinned it),
   which this doc's staged-execution section originally held
   the line on — see that section for the amended reasoning. Staged units with
   in-commit ledger flips are exactly what let the Phase 4 card-engine port
   land at zero pixel diff; this phase is materially larger (18 files, ~8,600
   driver lines, two new primitives) and one reviewable blob would forfeit that
   discipline. Stages **0, 1, and 6 are independently mergeable** (6 needs only
   0), and **4 and 5 parallelize after 1**.

**Decided by the author, not separately ruled on — revisit if implementation
contradicts them:**

3. **Two primitives, `TextField` + `RichTextSurface`** (Decision 1), rather
   than one — so the plain-text cases do not carry the rich-text risk, and the
   toolkit's `Input`/`TextArea` get a home.
4. **Two content codecs on one surface** — `html` for Page, `runs` for Slide
   (Decision 4) — rather than HTML-only with a program-side converter, which
   would require parsing HTML above the boundary.
5. **`sdk/system/keyboard.ts`'s broker collapse belongs to #876, not this phase**
   (Decision 6). Phase 5 only removes the *editors'* dependence on the DOM
   path; the broker's own collapse reaches the 26 files that name
   `keyboard.ts` in an import specifier, most outside the editor fence.
6. **`CodeEditor` → `sdk/platform/vendors/codemirror.ts` now, in this phase**
   (Decision 5), consistent with the xterm/pdfjs precedent — even though it is
   not strictly required to unfence any of the 18 files.

## Context

`tsconfig.drivers.json` holds **26 files**. Eighteen of them are the editor
fence this phase exists to unfence: page×4, slide×5, sheet×2, paint×4,
burst×3. They are fenced because rich text editing is the one capability the
`El` node handle deliberately does not model — contenteditable, Selection and
Range surgery across a shadow boundary, IME/composition, clipboard with a
`DataTransfer`, and native undo.

Three shared `js/` modules sit behind them and are in scope with the fence:
`js/shadow-selection.ts` (102), `sdk/lib/history.ts` (248), `sdk/system/keyboard.ts`
(114).

## Measured inventory (this branch, `4e24ac6a`)

Line counts are `wc -l`. "no-DOM errors" is the count of diagnostics the file
produces when added to `tsconfig.nodom.json`'s `files` and compiled under the
no-`dom` lib — i.e. the true, measured size of each file's DOM fence, not a
guess from its size.

| File | Lines | no-DOM errors | The DOM surface it actually needs |
|---|---:|---:|---|
| `apps/sheet/sheet-window.ts` | 1125 | 112 | grid built with 26× `createElement`; contenteditable cell editor + `createRange`/`restoreRange`; `elementFromPoint`; document pointer listeners for resize drags; formula-bar `<input>` |
| `apps/slide/slide-window.ts` | 1320 | 101 | stage + card DOM; per-object `contenteditable` text with `execCommand`, `savedRangeWithin`/`restoreRange`; drag/resize pointer stack; `activeElement`; `composedPath` contenteditable guard |
| `js/apps/page/page-window.ts` | 829 | 72 | the `.write-editor` contenteditable; 6× `execCommand` + `queryCommandState`/`Value`; `DOMParser` sanitizer; `createRange`/`DocumentFragment` insertion; `ClipboardEvent`; `selectionchange`; `window.print()` + a document `<style>` |
| `js/apps/sheet/overlay.ts` | 563 | 50 | floating clipart/FancyText images over the grid: `createElement`, `createElementNS`, drag/resize handles, a popover — **no text editing** |
| `apps/burst/burst-window.ts` | 1454 | 43 | SVG canvas (`createElementNS`×7), pointer tool stack, a `<textarea>` text overlay, `getBBox` |
| `js/apps/paint/paint-window.ts` | 672 | 36 | multi-canvas stroke stack + `PointerEvent`×12 — **no text at all** |
| `apps/page/find.ts` | 305 | 35 | panel markup (`createElement`), and the real part: `createTreeWalker` over text nodes → wrap matches in `<span class="write-find-hit">` |
| `apps/page/float.ts` | 191 | 17 | a popover positioned off `getBoundingClientRect` of a selected embed; `ResizeObserver` |
| `js/apps/slide/present.ts` | 145 | 16 | a body-mounted fullscreen overlay + `document.adoptedStyleSheets` |
| `js/apps/slide/render.ts` | 152 | 14 | `createElementNS` for card objects |
| `js/apps/burst/export.ts` | 110 | 10 | `XMLSerializer`, `Image`, an offscreen canvas for PNG export |
| `js/apps/paint/index.ts` | 436 | 10 | **zero DOM of its own** — every error cascades from `share.ts`'s canvas types |
| `js/apps/slide/rich.ts` | 99 | 9 | `renderRich`/`serializeRich` — build and walk a contenteditable into `{text,b,i,u}` runs |
| `js/apps/paint/share.ts` | 196 | 5 | `HTMLCanvasElement` / `CanvasRenderingContext2D` in the cursor-loop signature |
| `js/apps/paint/strokes.ts` | 118 | 2 | `CanvasRenderingContext2D` param + `Image` |
| `js/apps/slide/transition.ts` | 24 | 1 | one `HTMLDivElement` param; body is `el.animate(...)` |
| `apps/page/index.ts` | 457 | 1 | one `HTMLElement` annotation, at the `pdfFromTallElement(entry.editor)` call |
| `apps/burst/render.ts` | 632 | **0** | **already DOM-free** — it runs entirely on burst-window's app-local `SvgSurface` seam |

Shared modules in scope:

| File | Lines | State |
|---|---:|---|
| `js/shadow-selection.ts` | 102 | 4 exports (`editorSelection`/`savedRangeWithin`/`restoreRange`/`selectionInside`). Bridges Chromium's `ShadowRoot.getSelection()` and standard `getComposedRanges()`. Consumers: page-window, page/find, sheet-window, slide-window. **Deleted by this phase.** |
| `sdk/lib/history.ts` | 248 | Already pure and bun-tested (`undo-history.test.ts`, 315 lines). One residue: `historyKeydown` carries a `KeyboardEvent` overload alongside its `KeySample` one. |
| `sdk/system/keyboard.ts` | 114 | A `window` capture-phase keydown broker + `isTextInput`, which has a `KeySample` fast path (`k.inText`) and a DOM path (`composedPath`, `Element`, `isContentEditable`). 25 files call one of its two exports, and 26 name it in an import specifier (the 26th, `shell/main.ts`, imports it only for its side effect) — see Decision 6 for the breakdown and what each figure counts. |

### Corrections to #862 and to the epic

1. **The ledger is 26, not 35.** #862 was written pre-#871; the card-engine
   leg took it 34 → 26. The 18-file editor list in #862 is exact and current.
2. **`apps/burst/render.ts` is already DOM-free** and produces zero
   diagnostics under the no-DOM lib. It is a free ledger −1 with no code
   change, available in the first PR of this phase.
3. **Three more files are near-free**: `slide/transition.ts` (one param type
   → `El.animate`, which already exists), `page/index.ts` (one annotation),
   and the paint trio `strokes`/`share`/`index` (canvas types → the
   `CanvasEl.ctx()` handle from Phase 3, already typed as the webworker-lib
   `OffscreenCanvasRenderingContext2D`).
4. **#862 calls this "the 18 fenced editor files" as if they were one
   problem. They are not.** By measured DOM surface, only six of the eighteen
   are about text at all: `page-window`, `page/find`, `slide-window`,
   `slide/rich`, `sheet-window`'s cell editor, and `burst-window`'s textarea
   overlay. The other twelve are canvas (paint×4), SVG (burst×2, slide/render),
   a data grid (sheet-window's table, sheet/overlay), a body-mounted overlay
   (slide/present), and popovers/animation. Those ride primitives that already
   exist — `CanvasEl`, `El`, `Surface` — and the plan below routes them there
   rather than through the text primitive.
5. **`apps/scribe/` is named in the epic's Phase 5 line ("port page /
   scribe / slide / sheet / paint / burst") but has no fenced files.** Scribe
   already runs on the `CodeEditor` widget. Nothing to do; the epic line is
   stale.
6. **`apps/text/` has no driver.** `text-window.ts` is 11 lines that
   re-export `onPageHide` under a historical name, and it is already in
   `tsconfig.nodom.json`. Text is the reference spine (`.claude/rules/gui-apps.md`
   § "Porting a file-backed document editor"), not a port target.

## Decision 1 — scope: two platform primitives, and a hard line about what is not text

**Decided (author's call — see Decisions item 3): `sdk/platform/text-input.ts`
(`TextField`) and `sdk/platform/rich-text.ts` (`RichTextSurface`), plus one
pure bun-tested mapping leaf `sdk/platform/text-offsets.ts`. Nothing else
new.**

Text editing qualifies as a platform primitive under the epic's own test: it
wraps a native browser capability — IME, caret, autocorrect, spellcheck,
native undo — that code above the boundary cannot reproduce. But the fence
contains two genuinely different shapes, and collapsing them into one
primitive would make the easy one carry the hard one's risk:

- **Plain text.** Sheet's cell editor (a single-line contenteditable span),
  Burst's text overlay (a real `<textarea>`), and the toolkit's existing
  `Input`/`TextArea` widgets. Value is a string; position is an integer. Low
  risk, and it re-homes DOM that `sdk/gui/toolkit.ts` owns today.
- **Rich text.** Page's whole-document HTML editor, and Slide's per-object
  bold/italic/underline runs. Value is structured; position needs a defined
  space. This is the hard one and it should be the only thing carrying that
  risk.

**Not a new primitive, explicitly:**

| Fenced work | Rides |
|---|---|
| Paint's canvas stack | `sdk/platform/canvas.ts` `CanvasEl` (Phase 3) |
| Burst's + Slide's SVG | a promoted `SvgSurface` (Decision 7) |
| Sheet's grid + overlay | `El` + existing toolkit widgets |
| Slide's present overlay | `sdk/gui/surface.ts` `Surface` |
| `slide/transition.ts` | `El.animate` |
| Page's print | `sdk/platform/print.ts`, ~40 lines (Decision 7) |

## Decision 2 — a position is a number; nothing holds a `Node`

**Approved.** This is the crux of the phase, and the single highest-risk
decision in it, so state it plainly:

> **The surface owns a flat text space. A position in a document is an
> integer offset into that space. A range is `{ from, to }`. Nothing above
> `sdk/platform/` ever holds a `Node`, a `Range`, a `StaticRange`, or a
> `Selection`, and no opaque "selection token" is minted to smuggle one.**

The offset space is defined precisely, because an under-specified traversal
is how this kind of mapping rots:

> `surface.getText()` is the concatenation, in document order, of every text
> node's data inside the editor, where each `<br>` and each block-element
> boundary contributes exactly one `"\n"` and each atomic embed (an element
> matched by the surface's **embed recognizer** — a FancyText `<svg>`, a
> clipart `<img>`) contributes exactly one `"￼"` (OBJECT REPLACEMENT
> CHARACTER). Offsets index that string in UTF-16 code units.

### Embeds are RECOGNIZED, never re-marked — a back-compat requirement

An earlier draft of the paragraph above defined an atomic embed as "an element
carrying `data-embed-id`". **Nothing in the tree writes that attribute**, and
the correction matters for documents users have *already saved*, not just for
new code. What Page actually persists:

| Embed | Marker | Written at | Read back at |
|---|---|---|---|
| Clipart | `data-clipart-id` (on an `<img class="clipart">`) | `js/apps/page/page-window.ts:489` | — |
| FancyText | `class="fancytext"` + `data-text` + `data-style` (on an `<svg>`) | `sdk/lib/fancytext.ts:563-564` | `js/apps/page/page-window.ts:740-741` |

(The FancyText markup is written by the **shared** `sdk/lib/fancytext.ts`, not by
anything under `apps/page/` — and its header comment at `:7-8` says the
attributes exist precisely "so it round-trips through the VFS verbatim". That
round-trip is a contract, not an implementation detail.)

Under a `data-embed-id` definition, **every Page document already on disk would
stop having embeds**: the SVG's own child text and the `<img>` would enter the
offset space as ordinary content, `embedAt` would return `null`, and selection,
`replaceEmbed` and `removeEmbed` could not address them — so float, edit and
delete would silently break on reload, with no error and no failing test unless
someone opens a pre-port file.

**Resolution: recognize the existing markers; do not normalize, and never write
a synthetic marker.** The surface takes an **embed recognizer** as part of its
policy — for Page, exactly today's selector `svg.fancytext, img.clipart`, which
is already what the click handler matches (`page-window.ts`'s
`closest("svg.fancytext, img.clipart")`) — plus a `kind` label per rule:

```ts
export interface EmbedRule { selector: string; kind: string }
// PAGE_EMBEDS = [
//   { selector: "svg.fancytext", kind: "fancytext" },
//   { selector: "img.clipart",   kind: "clipart"   },
// ]
```

**Normalizing during `setHtml` was the alternative and it is rejected.**
Stamping a synthetic id on load means either it leaks into `getHtml()` — which
is simultaneously the persisted body, the collab payload (`collabRead`/
`collabWrite`) and the undo snapshot, so a single leak rewrites the user's file
and every peer's copy — or it must be stripped on every way out, and one missed
path persists it silently. Recognition has neither failure mode.

Two rules follow, and both are verification items, not commentary:

1. **`getHtml()` must round-trip an existing document byte-identically.** The
   port may not add, remove or reorder an attribute on a pre-existing embed.
2. **`EmbedInfo.id` is a session-scoped runtime identity, not persisted state.**
   It is minted by the surface to address an embed across a single session, and
   is re-minted after any `setHtml` (reload, revert, collab apply). A program
   must never store it, put it in a document, or send it to a peer. `data-
   clipart-id` remains the clipart's own persisted identity and is untouched.

Two properties make this safe rather than aspirational. **Both are part of the
approved decision, not incidental commentary — an implementation that loses
either has lost the reason the decision was made:**

1. **The space is the platform's own.** Programs use offsets only to talk
   back to the surface. They must never index the HTML string with one. That
   kills the hardest failure mode in offset-model editors — offset/serialized-
   form drift — because the two are never required to agree.
2. **Formatting never takes an offset.** `format("bold")` operates on the
   live selection, exactly as `document.execCommand` does today. Offsets are
   used for only three things: saving and restoring a caret across an async
   gap (the link dialog, the FancyText/clipart pickers), addressing find
   matches, and addressing embeds. In all three, no edit happens between
   read and use.

**The opaque token was considered and rejected** (`const m =
surface.markSelection(); … surface.restore(m)`): it is smaller and carries no
traversal risk, and the architecture would technically permit it — `El` is
opaque too. **The settled rationale for rejecting it: it is a `Range` wearing
a number**, and it buys nothing back — with a token, find-matching still
cannot happen above the line (the program can't see text positions), Slide's
run serialization still cannot happen above the line, and every future feature
that wants to reason about "where" has to come back down. Offsets are values:
comparable, serializable, and testable in `bun test`.

**Mitigation for the traversal risk.** The DOM↔offset mapping goes in
`sdk/platform/text-offsets.ts` written against a minimal structural node view
(`{ nodeType, data?, childNodes, tagName? }`) — the same trick
`apps/burst/render.ts` already uses for `SvgEl`, and the same shape as
`sdk/gui/internal/card-table-geom.ts`. That makes it bun-testable with plain objects,
with `rich-text.ts` supplying real nodes through a five-line adapter. This is
the file where a regression would be subtle, so it gets real unit tests
before it has a consumer.

**Where this replaces `shadow-selection.ts`.** All four of its exports
collapse into surface methods and the module is **deleted**, not re-exported:

| Today | Becomes |
|---|---|
| `editorSelection(root)` | internal to `rich-text.ts` (the Chromium `ShadowRoot.getSelection()` / `getComposedRanges()` branch survives verbatim, one layer down) |
| `savedRangeWithin(root, editor)` | `surface.selection(): TextSelection \| null` |
| `restoreRange(root, range)` | `surface.select(range)` |
| `selectionInside(root, editor)` | `surface.selection() !== null` |

## Decision 3 — the typed event surface (epic locked decision 5)

No DOM event type crosses upward. Handlers receive value samples, modeled on
`PointerSample`/`KeySample`:

```ts
// sdk/platform/text-input.ts
export interface TextRange { from: number; to: number }            // caret when from === to
export interface TextSelection extends TextRange {
  direction: "forward" | "backward" | "none";
}

/** One `input` event, flattened. `composing` is true for the input events a
 *  browser fires DURING an IME composition — a handler that commits on those
 *  double-inserts. */
export interface InputSample {
  readonly inputType: string;      // "insertText" | "deleteContentBackward" | …
  readonly data: string | null;
  readonly composing: boolean;
}

export interface CompositionSample {
  readonly phase: "start" | "update" | "end";
  readonly data: string;
}

/** A paste, flattened off `DataTransfer` — which never crosses. `shift` is
 *  carried explicitly: the lib's `ClipboardEvent` type omits it, and Page's
 *  shift-paste "insert as plain text" path depends on it (today's driver
 *  casts to `ClipboardEvent & { shiftKey?: boolean }` to get at it). */
export interface PasteSample {
  readonly text: string;
  readonly html: string;
  readonly shift: boolean;
}
/** What the handler wants done. Returning nothing means "default".
 *  ANY verdict other than "default" cancels the browser's own paste — see
 *  "The paste path must carry a policy" under Decision 4. */
export type PasteVerdict =
  | "default"                                       // let the browser paste
  | "cancel"                                        // consume, insert nothing
  | { insertText: string }                          // plain text, no markup
  | { insertHtml: string; policy?: HtmlPolicy };    // sanitized; surface default if omitted

export interface CopySample { range: TextRange; text: string; html: string }
```

`KeySample` gains one field, **`composing: boolean`**, for the same reason
`inText` exists: the host computes it so a program never asks the DOM. It is
required by the honest handling of Enter and Escape in a cell editor.

**`beforeinput` is specified but not shipped.** Its boundary shape is
`onBeforeInput(fn: (s: InputSample) => boolean | void)` where returning
`false` cancels. No file in the fence uses `beforeinput` today, and the
epic's rule is that a capability lands with its first consumer. It goes in
the moment an editor needs input-level veto (an input mask, a max length, a
schema-constrained document) and not before.

## Decision 4 — content crosses as values, in one of two codecs

```ts
// sdk/platform/rich-text.ts
export interface TextRun { text: string; bold?: boolean; italic?: boolean; underline?: boolean }
export interface LinkInfo { from: number; to: number; href: string; text: string }
export interface EmbedInfo { id: string; kind: string; from: number; rect: Rect }

/** Declarative sanitize policy — plain data plus one pure string predicate.
 *  The DOM walk that enforces it lives in platform; the POLICY is app domain
 *  (Page's `isAllowedClipartSrc` / `sanitizeLinkUrl` stay in page-model.ts). */
export interface HtmlPolicy {
  readonly dropTags: readonly string[];        // script, iframe, object, embed, link, meta, style
  readonly dropAttrPrefixes: readonly string[]; // ["on"]
  readonly urlAttrs: readonly string[];        // ["href", "src"]
  allowUrl(attr: string, url: string): boolean;
}

export interface RichTextSurface {
  // ── content (values only) ──
  // `policy` is OPTIONAL everywhere it appears below: omitted, the surface's
  // own policy (required at attach time) applies. There is deliberately no
  // way to put markup into the surface without a policy — see below.
  getHtml(): string;
  setHtml(html: string, policy?: HtmlPolicy): void;
  getRuns(): readonly TextRun[];
  setRuns(runs: readonly TextRun[]): void;
  getText(): string;                     // the offset space's authority
  length(): number;

  // ── selection (offsets in getText()'s space) ──
  selection(): TextSelection | null;
  select(r: TextRange): void;
  selectedText(): string;

  // ── editing ──
  format(cmd: string, value?: string): void;                 // wraps execCommand
  formatState(cmds: readonly string[]): { active: Set<string>; block: string };
  insertHtml(html: string, at?: TextRange, policy?: HtmlPolicy): void;
  insertText(text: string, at?: TextRange): void;
  linkAt(pos: number): LinkInfo | null;
  setLink(r: TextRange, link: { href: string | null; text?: string }): void;

  // ── find highlighting (the platform owns the paint) ──
  setHighlights(ranges: readonly TextRange[], activeIndex: number): void;
  clearHighlights(): void;
  revealHighlight(index: number): void;

  // ── embeds ──
  embedAt(pos: number): EmbedInfo | null;
  setEmbedSelected(id: string | null): void;
  replaceEmbed(id: string, html: string, policy?: HtmlPolicy): void;
  removeEmbed(id: string): void;
  /** One-shot re-read of an embed's viewport box. */
  embedRect(id: string): Rect | null;

  // ── state + typed events ──
  setEditable(on: boolean): void;
  focus(): void;
  isComposing(): boolean;
  onInput(fn: (s: InputSample) => void): Dispose;
  onComposition(fn: (s: CompositionSample) => void): Dispose;
  onPaste(fn: (s: PasteSample) => PasteVerdict | void): Dispose;
  onSelectionChange(fn: (s: TextSelection | null) => void): Dispose;
  onEmbedClick(fn: (e: EmbedInfo & { double: boolean }) => void): Dispose;
  /** Geometry of the CURRENTLY SELECTED embed (`setEmbedSelected`), re-reported
   *  whenever it moves or resizes for ANY reason — editor scroll, host resize,
   *  reflow from an edit above it — and `null` when it is deselected or leaves
   *  the document. The platform owns the scroll listener and the
   *  `ResizeObserver`; see "A selected embed needs live geometry" below. */
  onEmbedGeometry(fn: (e: { id: string; rect: Rect } | null) => void): Dispose;
  onLinkClick(fn: (href: string) => boolean): Dispose;   // true = consumed
  onKeys(fn: (k: KeySample) => void): Dispose;
}

export function attachRichText(
  // CORRECTED 2026-08-13 — this read `hostEl: unknown` and is now a real type.
  // See the correction note directly below the block.
  hostEl: HostEl,
  opts: {
    className: string;
    contentCss: string;
    /** REQUIRED. The surface's default sanitize policy — no surface exists
     *  without one, so no code path can insert markup unsanitized. */
    policy: HtmlPolicy;
    /** REQUIRED for a surface with embeds. How to recognize an atomic embed
     *  in markup the surface did not author (i.e. every saved document). */
    embeds?: readonly EmbedRule[];
  },
): RichTextSurface;
```

> **CORRECTION (2026-08-13) — typed handles on both sides of this phase.**
>
> As drafted, this phase specified `attachRichText(hostEl: unknown)` while
> **stage 1 had already shipped `attachTextField(el: El)`** — a real type
> (`sdk/platform/text-input.ts:115`). Two entry points into the same module,
> one typed and one not, with nothing in the doc explaining the difference.
> There isn't one: it was drift, and it resolves toward the typed side.
>
> `attachRichText` takes **`HostEl`** (`sdk/platform/dom.ts`) — the branded
> opaque handle a widget's `.hostEl()` hands out. Concretely, for Page:
>
> ```ts
> // page/view.ts (DOM-free, no-DOM gate)   →   page/index.ts
> withEditorHost: (fn: (el: HostEl) => void) => editorHost.hostEl(fn),
> // page/index.ts
> view.withEditorHost((el) => { surface = attachRichText(el, { … }); });
> ```
>
> No cast at the call site, and `el.contentEditable = true` from a program is a
> compile error rather than a convention. `attachTextField(el: El)` is
> unchanged — `El` is platform's own node handle and is already a real type; a
> caller that holds a `HostEl` instead reaches `El` through platform's
> `elOfHost`, never a cast.
>
> An opaque handle is a REAL TYPE, never `unknown`: `unknown` permits forgery,
> is undiscoverable, and defers the contract to a runtime throw. The brand
> closes inspection and literal forgery; PROVENANCE (nobody outside `sdk/`
> calling the mint) is closed by `scripts/check-host-mint.mjs`, not by the type
> system, and a deliberate `as unknown as HostEl` cast remains possible and
> rule-banned. Canonical statement, with the burn-down posture for the `unknown`
> seams still in the tree: `.claude/rules/platform-layering.md`.

**The paste path must carry a policy — this is a security correction, not an
ergonomic one.** Page sanitizes pasted HTML today: `sanitizeFragment`
(`js/apps/page/page-window.ts:335`, called at `:691`) `DOMParser`-parses the
clipboard markup, strips event handlers and unsafe URLs, and only then inserts
it — after the driver has already called `e.preventDefault()`. The earlier
`PasteVerdict` lost both halves of that. `{ insertHtml: string }` named no
policy, and `attachRichText` had no default one, so the surface had nothing to
sanitize with; and a handler that instead called `surface.insertHtml(...)`
imperatively and returned nothing would fall through to `"default"`, letting
the browser paste the **raw, unsanitized** markup on top of the sanitized copy.
After Page becomes DOM-free it cannot sanitize for itself, so the platform must.
Three rules close it:

1. **`attachRichText` requires an `HtmlPolicy`.** Every markup entry point —
   `setHtml`, `insertHtml`, `replaceEmbed`, and the paste verdict — sanitizes
   with it unless a call passes a narrower one. There is no unsanitized path,
   and "forgot the policy" is not expressible.
2. **Any verdict other than `"default"` cancels the browser's own paste**
   (`"cancel"`, `{insertText}` and `{insertHtml}` all do), reproducing today's
   `preventDefault()`. `"cancel"` exists so a handler can consume a paste
   without inserting anything.
3. **Handle the paste in the verdict, not by side effect.** Calling
   `insertHtml` from inside the handler *and* returning nothing is the
   double-insert bug above; the return value is the contract.

Page's shift-paste stays exactly what it is today: `sample.shift` →
`{ insertText: sample.text }`.

**A selected embed needs live geometry.** `EmbedInfo.rect` is a snapshot, and
`apps/page/float.ts` cannot work from a snapshot: it listens to editor
`scroll` (`:108`) and holds a `ResizeObserver` (`:109`), recomputing
`getBoundingClientRect()` (`:179-180`) on each, because the popover must stay
pinned to its embed while the user scrolls or the window resizes. A DOM-free
`float.ts` reading only `EmbedInfo.rect` would leave the popover stranded mid-air
on the first scroll. Of the two ways out — platform owns the anchored popover,
or platform reports updated geometry — **this design picks reporting**
(`onEmbedGeometry` + `embedRect`). The popover's *contents* are program UI
(toolkit widgets, Page's own actions); moving the whole popover below the
boundary would drag program chrome into platform to solve a positioning
problem. Platform owns the listener and the observer; the program keeps its
popover and just re-anchors on each report.

**Two codecs, deliberately** (author's call — see Decisions item 4; revisit if
implementation contradicts it). `html` serves Page, whose persisted body, whose
collab payload (`collabRead`/`collabWrite`), and whose undo snapshot are all
already an HTML string — so nothing new is invented. `runs` serves Slide,
whose model is `{text, b, i, u}[]` and which must never store or inject raw
HTML (its own header says so). The alternative — one HTML codec plus a
program-side runs↔HTML converter — is rejected because that converter would
have to parse HTML above the boundary, and the only ways to do that are a DOM
parse (illegal there) or regex (a security hole). `slide/rich.ts` keeps its
two pure functions (`hasFormatting`, `richToPlain`) and flips; `renderRich`
and `serializeRich` become the platform's `setRuns`/`getRuns`.

**`execCommand` is wrapped, not replaced.** It is deprecated, and it *is* the
current behavior — every bold, every list, every `formatBlock`, every
`insertText` on shift-paste. Reimplementing formatting above it would
guarantee behavior change on a phase whose bar is zero behavior change. The
platform is the layer allowed to hold deprecated DOM; `format()` and
`formatState()` are thin wrappers over `execCommand` /
`queryCommandState` / `queryCommandValue`, moved down one layer unchanged.

**Find highlighting stays span-wrapping, inside platform.** The tempting
modernization is the CSS Custom Highlight API (`CSS.highlights` + `Highlight`),
which paints without mutating the DOM and would let `serializeBody`'s
strip-before-save disappear. It is rejected for this phase: `::highlight()`
does not support `border-radius`, and `.write-find-hit` uses
`border-radius: 1px`. A one-pixel radius is exactly the kind of thing a
byte-diff catches and a reviewer's eye does not. The existing wrap-in-`<span>`
implementation moves down verbatim; `getHtml()` strips the hit spans on the
way out, so the program never sees them (today Page's `serializeBody` does
that itself — same behavior, one layer lower).

**Embeds cross as markup, not nodes.** `insertHtml(html, policy)` takes a
string. Clipart already produces one (`{ dataUrl, title, id }` → an `<img>`
string). FancyText does not: `renderFancyText(text, styleId)` returns a live
`SVGElement`. So `sdk/lib/fancytext.ts` grows a sibling
`renderFancyTextMarkup(text, styleId): string | null`, implemented by
serializing what its existing builders produce. `fancytext.ts` itself stays
DOM-ful and unfenced-but-unported (it is on #876's service tail) — this phase
only needs the string-returning door, not the whole port. That is the honest
minimum, and it is called out as work rather than assumed.

## Decision 5 — `CodeEditor`: the CodeMirror wrapper moves to platform, the widget stays

`sdk/gui/toolkit.ts`'s `CodeEditor` reaches DOM three ways today — `this.el`
handed to CodeMirror as its parent, a `ResizeObserver` for deferred mount, and
`el.isConnected`/`clientWidth` reads — and it is one of the reasons
`toolkit.ts` carries a `ResizeObserver` entry in `check-gui-dom.mjs`'s
allowlist.

**Decided — do it in this phase (author's call, Decisions item 6; revisit if
implementation contradicts it): `js/code-editor.ts` (318 lines) moves to
`sdk/platform/vendors/codemirror.ts`; `CodeEditor` stays a `sdk/gui/` widget
and becomes a thin composition.** The mount-deferral moves onto
`El.observeSize`, which already exists. It is not strictly required to unfence
any of the 18 files — it lands here because it is the last vendored DOM
library in `js/` and it narrows a `toolkit.ts` allowlist entry on the way past.

Justification, in order:

- **Precedent.** The epic names "third-party DOM lib wrappers (CodeMirror,
  xterm, pdfjs, greenfield)" as platform, and Phase 3 already moved xterm,
  ghostty, pdfjs, and emulatorjs into `sdk/platform/vendors/`. CodeMirror is
  the last one still sitting in `js/`.
- **It injects and owns its own DOM,** which is exactly the property that
  makes a library platform-hosted rather than widget-hosted: the toolkit
  cannot drive it through `El` because it does not control what is inside.
- **It does not need `RichTextSurface`.** CodeMirror has its own document
  model, its own offsets, its own selection, its own IME handling, and its own
  undo. Routing it through the new primitive would mean two engines fighting
  over one contenteditable. The boundary is documented instead: *CodeMirror
  owns everything inside its mount; the platform wrapper exposes
  value/selection/change; `RichTextSurface` never touches it.*
- **Text is unaffected.** `apps/text/` rides the `CodeEditor` widget and
  its `.setCollab()`; the widget's public API does not change.

The payoff is concrete: `toolkit.ts`'s allowlist entry loses `ResizeObserver`
(shared with `DataTable`/`IconGrid`/`Canvas`/`viewportHydrator` — so the entry
narrows rather than disappears), and the last vendored DOM library leaves
`js/`.

## Decision 6 — undo/redo, `win._history` / `win._revert`, and the keyboard broker

**`sdk/lib/history.ts` stays where it is, essentially unchanged.** It is
already pure, already bun-tested, and already the shared snapshot model for
Page/Sheet/Slide/Text/Paint. Its `enabled()` gate — which disables the whole
stack during a live share session so a whole-document restore can't clobber
peers — is exactly right and survives. One deletion: `historyKeydown`'s
`KeyboardEvent` overload goes, leaving the `KeySample` signature only. That
overload is the compatibility layer this phase is supposed to remove.

**`win._history` and `win._revert` move onto #874 W6's `window-state.ts` typed
accessor pair; Phase 5's editors consume that seam rather than `win._*`.** They
are installed today by each app's `index.ts` on the opaque `win` handle and
consumed by `sdk/system/documents.ts` (`DocWin._history` / `_revert`).

This **supersedes an earlier reading of this section — "they survive
unchanged"** — which contradicted #874 (both docs were approved, so both
readings were live). **#874 wins for both.** The *reason* differs between the
two, though, and the difference matters because the obvious argument covers only
one of them.

**They are declared in different places** (verified, so the next implementer
does not have to re-derive it — and does not get confused grepping
`globals.d.ts` for `_revert` and finding nothing):

| Expando | Declared in | Consumed |
|---|---|---|
| `_history` | `js/types/globals.d.ts:84`, inside the `interface HTMLElement` augmentation (alongside `_instance` at `:83` and `_closeAction` at `:108`) | `sdk/system/documents.ts` |
| `_revert` | **not in `globals.d.ts` at all** — `sdk/system/documents.ts:74`, on the local `DocWin` interface | `sdk/system/documents.ts:276, 283, 291, 333` |

- **`_history` is forced to move.** It lives in the augmentation, and retiring
  that augmentation **is** #877 item 3 — which #874 W6 explicitly unblocks. If
  "survive unchanged" stood, the augmentation would have to stay alive and #877
  item 3 could never close.
- **`_revert` moves on the design ground alone.** The augmentation argument does
  **not** apply to it: it is a `DocWin` member, so deleting `globals.d.ts` does
  not touch it. It moves anyway because per-window state belongs to the window
  layer, and because splitting the pair across two mechanisms — `_history` in a
  `window-state.ts` WeakMap, `_revert` left as a `DocWin` expando — would leave
  exactly the kind of half-migration this epic exists to remove.

So the target shape for both is #874 Decision 4's interned-handle `WeakMap`s in
`sdk/system/windows/internal/window-state.ts` — one typed accessor pair per concern — with
the editors calling those accessors.

**Their behavior is unaffected by where the state lives, and none of it is
DOM** — `{ canUndo, undo, canRedo, redo }` and `{ enabled, flush, apply }` are
plain function bags. The editors keep gating both on
`!isSharing(entry) && isWritablePath(path)`, and `_revert.apply` keeps
reloading through the same sanitize/load path as a normal open, then
re-baselining history with `sync()`. All of that survives the move verbatim.

**Ordering note — #874 W6 ↔ Phase 5 (either order is fine; neither implementer
should be surprised).** If a Phase 5 stage lands **before** #874 W6, it may keep
the expandos temporarily and W6 converts its call sites along with everyone
else's; if **W6 lands first**, Phase 5's editors consume the accessors from the
start. Either way the end state is the WeakMap seam — a temporary expando is not
the target shape, and a Phase 5 PR that keeps one should say so rather than
present it as settled. The same note is recorded in #874's design doc.

**One rule the surface must respect: it must not swallow Ctrl/Cmd+Z.** When
`enabled()` is false, `historyKeydown` returns false today and the browser's
own contenteditable undo takes over. `RichTextSurface.onKeys` therefore does
not `consume()` undo chords; the program decides, exactly as now.

**`sdk/system/keyboard.ts`.** Its window-level capture listener is a platform concern
and `sdk/platform/dom.ts` already has the seam (`onGlobalKeys`, which computes
`inText` off the composed path). The clean end state is: the broker's listener
rebases onto `onGlobalKeys`, handlers take `KeySample`, and `isTextInput`
collapses to `(k: KeySample) => k.inText` with its DOM path deleted.

**Decided — the collapse belongs to #876, not this phase** (author's call,
Decisions item 5; revisit if implementation contradicts it).

The scoping argument here is "the blast radius is mostly outside the editor
fence", so the figures below say exactly what they count — a bare number for
this surface is ambiguous three different ways (importers vs. call sites vs.
files merely naming the symbol), and the earlier draft mixed all three.
**Measured at `1035e55c`; re-measure before acting on them:**

- **26 files name `sdk/system/keyboard.ts` in an import specifier.** 23 of those
  statically import a binding; the other three are `shell/main.ts`'s bare
  side-effect `import "./keyboard.ts"` and the two lazy `import()` calls in
  `sdk/gui/menu.ts` and `sdk/gui/surface.ts`.
- **`pushHandler`: 24 call sites across 20 files** — 18 direct calls, plus 6
  through a local `const pushKeyHandler = pushHandler as …` alias
  (`shell/desktop/index.ts`, `shell/file-manager/path-bar.ts`, `shell/file-manager/quick-look.ts`, and
  `shell/boot-session.ts` ×3). 23 files mention the name at all; the extra three
  are comment-only (`js/icon-tile.ts`, `shell/taskbar/start-menu.ts`) or a
  commented-out call (`apps/crosshair/index.ts`). The alias exists
  precisely *because* the handler signature is mid-conversion — those four
  files are the ones a signature change hits hardest, and a count of direct
  calls alone would miss every one of them.
- **`isTextInput`: 12 call sites across 11 files** (`chopper-window.ts` has
  two). 13 files mention it; the two extra are comments in
  `sdk/platform/dom.ts` and `apps/chopper/input.ts`.

Most of that is outside the editor fence (window-shortcuts, desktop,
virtual-desktops, gui-app, run-dialog, file-picker, boot-session, path-bar,
quick-look, mandelbrot, chopper, amp). Changing the
handler signature touches all of them, which is #876's territory, not #862's.
So Phase 5 stays inside its fence: it removes only the *editor* callers'
dependence on the DOM path (they will all be feeding `KeySample`s after the
port anyway), and the broker's own collapse is filed against #876.

## Decision 7 — what the twelve non-text fenced files get

None of these needs a new primitive except one small print seam.

- **Paint (4 files).** `paint-window.ts`'s canvas stack goes on
  `sdk/platform/canvas.ts`'s `CanvasEl`; `CanvasEl.ctx()` is already typed as
  the webworker-lib `OffscreenCanvasRenderingContext2D`, so `strokes.ts`'s
  `applyStroke(stroke, ctx)` and `share.ts`'s cursor loop retype with no cast,
  and `index.ts`'s ten diagnostics — every one a cascade, not its own DOM —
  disappear. Pointer input is `El.onPointerStream` / `PointerSample`.
  `Image` decoding (`strokes.ts`, `burst/export.ts`) needs one platform
  helper, `decodeImage(src): Promise<ImageBitmap>`.
- **Burst (2 remaining).** `burst-window.ts`'s local `createSvgSurface()`
  and `render.ts`'s local `SvgSurface`/`SvgEl` interfaces are the Phase 3
  §6/§8 sketch. **Promote them**: `sdk/platform/svg.ts` exporting
  `SvgSurface`/`SvgEl` with `attachSvg(hostEl)`. `render.ts` then imports its
  types from platform instead of declaring an app-local mirror — the same
  import-direction cleanup the card-engine phase did for `card-engine/types.ts`.
  `export.ts` needs `XMLSerializer` (→ `svg.serialize(el): string`) and the
  offscreen PNG raster (→ `CanvasEl` + `decodeImage`).
- **Slide (3 non-text).** `render.ts` → the same `SvgSurface`.
  `present.ts` → `sdk/gui/surface.ts`'s `Surface`, which already models a
  body-mounted fixed host with z-bands and `dismissOn({escape})`.
  `transition.ts` → `El.animate`.
- **Sheet (grid + overlay).** The table is a `createElement` grid with a
  pointer-driven selection/fill-handle/resize layer — `El` work, plus
  `El.elementUnderPoint` (exists) for `elementFromPoint`. `overlay.ts`'s
  floating images, drag/resize handles, and popover are `El` + existing
  toolkit widgets (`Surface`/`openPopover` for the popover).
- **Page's print.** `window.print()`, a document-level injected `<style>`,
  and `classList` toggles on `document.documentElement` plus the shadow host.
  New: **`sdk/platform/print.ts`** — `printDocument({ hostEl, docCss,
  bodyClass, hostClass }): Promise<void>`, ~40 lines, which owns the
  idempotent style injection, the class toggles, the `afterprint` listener,
  and the cleanup. Page is its only consumer today.
- **Page's PDF export.** `apps/page/index.ts`'s single remaining
  diagnostic is `pdfFromTallElement(entry.editor)` — a live element crossing
  from program code into `js/export-pdf.ts`. `export-pdf.ts` stays fenced for
  #876, but must grow an opaque entry point (`pdfFromHost(hostEl: HostEl,
  opts)` — CORRECTED 2026-08-13 from `hostEl: unknown`, same reason as
  `attachRichText` above) so Page can hand it the surface's host instead of an
  `HTMLElement`. `export-pdf.ts` is a fenced DOM-typed module, so it unwraps
  through platform's `elOfHost(hostEl)` at its entry line — one checked
  boundary, not a cast.

## Per-app plan

**Page** — the deep one. `page-window.ts` becomes `view.ts` chrome plus a
DOM-free driver over `RichTextSurface`: `execCommand` calls → `format()`;
`DOMParser` sanitizer (`sanitizeFragment`, `:335`) → `PAGE_POLICY` passed once
to `attachRichText`, built from `page-model.ts`'s existing
`isAllowedClipartSrc`/`sanitizeLinkUrl` — so `setHtml`, paste and every insert
sanitize through it without Page naming it again;
`insertNodeAtRange` → `insertHtml(markup, savedSelection)`;
`findAncestorAnchor` → `linkAt(pos)`; the link dialog's `anchor.setAttribute`
surgery → `setLink(range, {href, text})`; the click handler's
`closest("svg.fancytext, img.clipart")` → `onEmbedClick` (that same selector
becomes `PAGE_EMBEDS`, the surface's embed recognizer — see "Embeds are
RECOGNIZED, never re-marked"); `selectionchange` →
`onSelectionChange`; `window.getSelection()?.toString()` for awareness →
`selectedText()`; the paste handler's `preventDefault()` + `sanitizeFragment` +
`insertNode` → one `PasteVerdict` return. `find.ts`'s panel becomes toolkit
widgets and its `createTreeWalker` matcher becomes pure string matching over
`getText()` + `setHighlights()` — which also makes it unit-testable for the
first time. `float.ts` positions its popover off `onEmbedGeometry` (its editor
`scroll` listener and `ResizeObserver` move into the surface), with
`embedRect(id)` for a one-shot re-read. The `CONTENT_CSS`
micro-sheet is passed to `attachRichText` as `contentCss` and adopted by the
surface. `index.ts` needs only the `pdfFromHost` change — paired, in the same
stage, with adding `pdfFromHost` to `js/export-pdf.ts`, which does not export
it today.

**Slide** — `slide-window.ts` splits three ways: the stage/card SVG onto
`SvgSurface`, the drag/resize/selection stack onto `El.onPointerStream`, and
per-object text editing onto `RichTextSurface` in `runs` mode. `rich.ts` keeps
`hasFormatting`/`richToPlain` and loses `renderRich`/`serializeRich` to
`setRuns`/`getRuns`. `present.ts` → `Surface`. `render.ts` → shared
`SvgSurface` types. `transition.ts` → `El.animate`.

**Sheet** — `sheet-window.ts`'s grid, headers, resize drags, and formula bar
go on `El`/widgets; the cell editor becomes a `TextField` on the cell span
(`enterEdit` → `setValue` + `select({from: len, to: len})` + `focus()`;
`commitEdit` → `value()`). `overlay.ts` is `El` + widgets. Sheet is where
`KeySample.composing` earns its place — see the honesty note below.

**Burst** — `burst-window.ts`'s SVG canvas onto the promoted `SvgSurface`, its
tool pointer stack onto `PointerSample`, and its `<textarea>` overlay onto
`TextField` (multiline, with the autosize measured through
`El.scrollWidth`/`scrollHeight`, both of which exist). `export.ts` onto
`svg.serialize` + `CanvasEl` + `decodeImage`.

**Paint** — no text. `CanvasEl` + `PointerSample`, per Decision 7.

**Text** — nothing. It is already the reference spine and its only "driver" is
an 11-line re-export already in `tsconfig.nodom.json`. The one indirect change
is Decision 5: `CodeEditor`'s implementation moves under it without an API
change, so Text's port surface is a no-op that must nonetheless be
byte-verified (it is the widest consumer of `CodeEditor`).

### Which drivers die outright

| Driver | Fate |
|---|---|
| `page/page-window.ts` | **deleted** — chrome to `view.ts`, logic to a DOM-free driver over `RichTextSurface` |
| `page/find.ts`, `page/float.ts` | survive as DOM-free modules (panel = widgets, matcher = pure) |
| `slide/slide-window.ts` | **deleted** — split into `view.ts` + a DOM-free stage controller |
| `slide/rich.ts` | shrinks to two pure functions |
| `slide/present.ts`, `slide/render.ts`, `slide/transition.ts` | survive, DOM-free |
| `sheet/sheet-window.ts` | **deleted** — grid controller + `view.ts` |
| `sheet/overlay.ts` | survives, DOM-free |
| `burst/burst-window.ts` | shrinks hard; SVG + textarea move to platform seams |
| `burst/export.ts`, `burst/render.ts` | survive, DOM-free |
| `paint/paint-window.ts` | **deleted** — canvas stack onto `CanvasEl` |
| `paint/strokes.ts`, `share.ts`, `index.ts` | survive, retyped |

## Staged execution plan — eight PRs (approved; overrides epic decision 7)

**Decided: this phase ships as eight staged PRs, not one.** The stage table
below enumerates stages **0 through 7**, and both endpoints are real,
separately-reviewable PRs — stage 0 "should land on its own" and stage 7 is the
cleanup that can only run after 2/3/4. So the count is **eight**, one per table
row; an earlier "seven" here was an off-by-one that read the highest stage
*number* as the stage *count*. That is an
explicit, approved **override of epic decision 7** ("one PR ships a phase" —
the fleet-execution reading, which #627 has since pinned as decision 7's
meaning), which this section previously held the line on. The reason is the Phase 4
evidence, not convenience: **staged units with in-commit ledger flips are what
let the card-engine port land at zero pixel diff.** A stage that ports one
surface, flips exactly its own ledger entries, and gets its own byte-diff is
reviewable against a specific before/after; one phase-sized blob is not, and
this phase is materially bigger than Phase 4 (18 files, ~8,600 driver lines,
two new primitives). Every stage flips its ledger entries **in the same
commit** as the port that earns them — that rule is unchanged and is the half
of decision 7 that still binds.

| # | Stage | Flips | Ledger | Depends on |
|---:|---|---|---:|---|
| 0 | **Cheap flips.** `burst/render.ts` (zero code change), `slide/transition.ts` (→ `El.animate`), `page/index.ts` (→ `pdfFromHost`) — **plus the supporting change to `js/export-pdf.ts`**, which must grow the host-taking `pdfFromHost` entry point that does not exist yet (see below) | 3 | 26 → 23 | — |
| 1 | **`TextField` + toolkit rebase.** `sdk/platform/text-input.ts`; `Input`/`TextArea` internals move onto it; `KeySample.composing` added | 0 | 23 | — |
| 2 | **`RichTextSurface` + Page.** `sdk/platform/rich-text.ts` (incl. the required `HtmlPolicy`, the `EmbedRule` recognizer, and `onEmbedGeometry`), `text-offsets.ts` (+ tests), `print.ts`, `fancytext` markup door; page-window/find/float ported. **Carries the back-compat requirement**: pre-port Page documents keep working and `getHtml()` round-trips them byte-identically | 3 | 23 → 20 | 1 |
| 3 | **`SvgSurface` promotion + Slide.** `sdk/platform/svg.ts`; slide-window/render/present/rich ported | 4 | 20 → 16 | 2 |
| 4 | **Sheet.** grid on `El`, cell editor on `TextField`, overlay on widgets | 2 | 16 → 14 | 1 |
| 5 | **Burst.** SVG surface + `TextField` overlay + `decodeImage`; export | 2 | 14 → 12 | 1, 3 |
| 6 | **Paint.** `CanvasEl` + `PointerSample` | 4 | 12 → 8 | 0 |
| 7 | **Cleanup.** delete `js/shadow-selection.ts`; delete `historyKeydown`'s `KeyboardEvent` overload; `CodeEditor` → `sdk/platform/vendors/codemirror.ts` | 0 | 8 | 2, 3, 4 |

**Stage 0 is cheap, but it is not free.** Only `burst/render.ts` is a genuine
zero-code-change flip. `slide/transition.ts` rewrites onto `El.animate`, and
`page/index.ts` cannot flip at all until **`js/export-pdf.ts` grows a
host-taking entry point**: that module exports `pdfFromText`,
`pdfFromImageSources`, `pdfFromElementPages(els: HTMLElement[], …)` and
`pdfFromTallElement(el: HTMLElement, …)` — the last two both take live
elements, and **there is no `pdfFromHost` today**. Adding it is a fourth file
in the stage (`export-pdf.ts` itself stays fenced for #876; this only opens the
narrow door — see Decision 7's "Page's PDF export"). Budget stage 0 as three
ledger flips across four touched files, not as a no-op.

**Independently mergeable:** 0, 1, 6 (6 needs only 0) — stage 0 in particular
is a four-file, small-diff ledger −3 that should land on its own.
**Serial:** 2 → 3, and 7 last. **Parallelizable after 1:** 4 and 5 alongside
2/3, in separate worktrees.

Ledger arithmetic: 26 − 18 = **8** remaining after the phase — `chopper-window`,
`tic80-driver`, wine×3, `amp/drum-synth`, and the 2 ambient `.d.ts`. None of
them belong to Phase 5 (see #876 and #877; note that #877 already records
`matter-globals.d.ts` as a free −1 available with no code change).

**Re-measure the ledger before trusting that arithmetic.** Every ledger figure
in this doc — the 26 baseline, the per-stage deltas, and the 8 residual — was
measured at `4e24ac6a`, and **the baseline has already moved since this doc was
written**: `4e24ac6a` is no longer the tip, and merges in flight change the
count (`amp/drum-synth` + `matter-globals.d.ts`, and TIC-80's driver). An
implementer must **count `tsconfig.drivers.json` at the time of the work** and
derive the stage deltas from that count, rather than recomputing from the
numbers above; the *shape* of the plan (which files each stage unfences) is what
this table is for. One collision is already known: `js/types/globals.d.ts` — one
of the "2 ambient `.d.ts`" counted in the residual above — is **claimed by #874
W6**, which deletes it while retiring the `interface HTMLElement` augmentation
(see Decision 6). **Phase 5 must not also count it.** If #874 W6 lands first,
the residual here is one lower than the arithmetic above says.

## Final-state rules (restated; violations = reject)

1. Ported program files under `js/**` contain **zero** DOM type names, no
   `document.`/`window.` reads, no `addEventListener`, no `.el`/`.raw` reads,
   no `wrapEl`/`wrapUnknown`, no `as any` / `as never` / `as unknown as` /
   `@ts-ignore`. Every cast lives inside `sdk/platform/`.
2. **Typed value events only.** No DOM event type crosses upward — including
   `ClipboardEvent`, `CompositionEvent`, `InputEvent`, and `DragEvent`. A
   missing payload field is added to the platform sample in the same commit
   (this is why `PasteSample.shift` and `KeySample.composing` are in the
   design and not discovered later).
3. **No opaque DOM smuggling.** No `SelectionHandle`, no `RangeToken`, no
   `Node` behind a type alias. Positions are integers.
4. **No compatibility layer left behind.** `js/shadow-selection.ts` is
   deleted, not emptied and re-exported. `historyKeydown`'s `KeyboardEvent`
   overload is deleted, not deprecated. `slide/rich.ts`'s
   `renderRich`/`serializeRich` are moved, not wrapped.
5. **Behavior preserved exactly** — every listener, style write, guard,
   ordering, cleanup, and timer accounted for against the pre-change file.
6. A missing capability is added **one layer down with its first consumer in
   the same PR** — never a workaround above the boundary. (This is why stage 1
   ships `TextField` *with* the toolkit rebase rather than as infrastructure.)

## Verification bar

**Four gates.** `bun run typecheck` (which runs the hardened no-DOM gate —
a flip is only real if that passes), `bun run lint` (oxlint, zero warnings),
`bun run format:check`, `bun test`.

**Visual fidelity by byte-identical screenshot**, the technique the
card-engine phase used to ship five scenes at zero differing pixels: run
`scripts/visual/shoot-windows.mjs` against this branch *and* a
`git worktree` of the pre-change rev on a second `dev-server.py` port, diff
with `png-diff.mjs`, and compare against the committed baseline gallery
(`.screenshots/baselines/c11c16bb/`). Determinism: `await document.fonts.ready`;
freeze animations with a no-op sheet adopted **inside each window's shadow
root**; blur inputs so no caret is captured; hide every non-target window
before an element screenshot; never strip `.fade-in`; **read at least one PNG
per run** — two broken captures diff to zero.

**Screenshots alone are insufficient for editors.** These scenarios must be
exercised live, headless, dispatching on the focused element:

1. **Caret placement.** Click mid-paragraph in Page; type; assert the text
   lands at the click point, not at the end. Then the same after a
   `setHtml()` reload (Revert to ▸) — the offset round-trip's sharpest edge.
2. **Multi-node selection.** Select across a bold run and a link in Page,
   press Bold; assert the whole selection toggles and the link survives.
   Repeat in Slide across two runs and assert `getRuns()` merges correctly.
3. **IME composition.** Drive a real composition (`compositionstart` →
   `compositionupdate` → `input` with `isComposing` → `compositionend`) into
   Sheet's cell editor and Page. Assert **no double insertion** and that
   Enter during composition does not commit the cell.
4. **Paste of rich content.** Paste HTML containing `<script>`, an `onclick`
   attribute, a `javascript:` href, and a disallowed `<img src>` into Page;
   assert all four are stripped and the visible text is unchanged. Then
   shift-paste the same payload and assert plain text. **Also assert the
   payload lands exactly once** — the double-insert this design corrects
   (sanitized copy from the handler + raw copy from an uncancelled browser
   paste) shows up as duplicated content with the unsanitized copy intact.
5. **Undo across a rename.** Edit a Page document, rename it in Filer
   (`followById` fires), then Ctrl+Z; assert the undo applies to the same
   document and the title stays correct.
6. **Collab remote-apply does not mark the doc dirty.** With `?mocknet=1`,
   apply a remote change through `collabWrite`; assert `markDocumentEdited`
   did **not** fire and the close button stays clean. Then make one local
   keystroke and assert it does fire.
7. **Find/replace.** Search a term with hits spanning an inline `<b>`; assert
   the count, that Next/Prev cycle and scroll, and — critically — that a save
   during an open find panel does **not** persist highlight spans.
8. **Read-only.** Open a Page file on a read-only path; assert the surface is
   not editable, the banner shows, and no save fires.
9. **`CodeEditor` no-op.** Text and Scribe byte-identical after stage 7.
10. **Pre-port document compatibility (stage 2, mandatory).** Save a Page
    document containing a clipart embed AND a FancyText embed on the rev
    *before* the port; open it on the ported rev and assert each is still an
    atomic embed — selectable, floatable (its popover anchors and follows a
    scroll), editable, deletable — and that `getHtml()` returns the stored
    markup **byte-identically** (no added, removed or reordered attribute).
    A green suite that only ever exercises documents created after the port
    proves nothing about this, which is exactly how the `data-embed-id`
    definition survived review.

**Query rendered widgets by their real tag** — a `ToolButton` renders
`<button class="yore-toolbar-btn">`, not the retired custom element; pierce
the shadow via `win.$root`. Screenshots upload via
`scripts/screenshot-upload.sh` and appear in the PR body as plain labelled
links (image embeds get stripped by the write path).

## Out of scope

- **Wine×3, `chopper-window.ts`, `tic80-driver.ts`, `amp/drum-synth.ts`, the
  two ambient `.d.ts`** — the eight ledger entries that are not editors
  (#876, #877). Wine is under active development; coordinate, do not touch.
  One of the two ambient `.d.ts` is `js/types/globals.d.ts`, which **#874 W6
  claims and deletes** (#877 item 3) — count it there, not here; see the
  re-measure note under "Staged execution plan".
- **`sdk/lib/fancytext.ts` (645), `sdk/lib/clipart.ts`, `js/export-pdf.ts`,
  `sdk/system/documents.ts`** — all DOM-ful shared services on #876's tail.
  This phase adds only the narrow doors it needs (`renderFancyTextMarkup`,
  `pdfFromHost`) and ports none of them.
  - **Caveat on `sdk/system/documents.ts`: it is unowned, and #874 W6 edits it
    anyway.** This doc puts it out of scope and on #876's tail, and #874 does
    not claim it either — but W6's sweep is "every `win._*` call site across the
    app tree", and `document-window.ts` is where `DocWin._history` (`:68`) and
    `DocWin._revert` (`:74`) are declared and read (`:257`, `:276`, `:283`,
    `:291`, `:333`). So the file gets touched by a leg that no doc assigns it
    to. Whoever runs W6 should expect to edit it; the rest of the file (the
    titlebar menu, drafts, promotion, recents, close prompts) still belongs to
    #876, and Phase 5 still ports none of it.
- **`sdk/system/keyboard.ts`'s broker collapse** — filed against #876; see Decision 6.
- **CSS closure.** The editors' content sheets (Page's `CONTENT_CSS`, Slide's
  stage CSS) move into the surfaces they belong to, but `css/` → zero is #878.
- **Fixing bugs found along the way.** Zero behavior change is the bar. Two
  are already visible and should be filed, not fixed: (a) Sheet's cell editor
  commits on `Enter` with no `isComposing` guard, which breaks IME candidate
  confirmation; (b) Page's shift-paste path relies on a `ClipboardEvent`
  property the lib type does not declare, currently reached by a cast.
- **A generic `RichTextBody` toolkit widget.** `page-window.ts`'s header
  already anticipates one. It should be extracted only when Slide and Burst
  have both landed and the shape is proven — not designed up front.

## How the open questions were settled

The questions this doc originally posed are answered. Recorded here so the
alternatives — and why each lost — are not lost with them.

**Ruled on by the repo owner:**

1. **Offsets, not an opaque selection token** (Decision 2). Positions are
   integers in a platform-defined text space; the token is rejected as *a
   `Range` wearing a number* that buys nothing back. The cost is a traversal
   spec that must be exactly right; the mitigation is the pure bun-tested
   mapping leaf `sdk/platform/text-offsets.ts`, written against a structural
   node view and tested **before it has a consumer**. The two safety
   properties — the offset space is never required to agree with the HTML
   string, and `format()` runs on the live selection — are part of the
   decision, not commentary.
2. **Eight PRs, not one** — one per row of the stage table (stages 0 through
   7) — an explicit override of epic decision 7 (fleet execution: "one PR
   ships a phase").
   Stages 0,
   1, and 6 are independently mergeable (stage 0 is a four-file, small-diff
   ledger −3), and 4/5 parallelize after 1. The half of
   decision 7 that still binds: every ledger flip lands in the same commit as
   the port that earns it.

**Decided by the author — no separate ruling; revisit if implementation
contradicts them:**

3. **Two primitives (`TextField` + `RichTextSurface`), not one** (Decision 1),
   so the plain-text cases don't carry the rich-text risk and the toolkit's
   `Input`/`TextArea` get a home.
4. **Two content codecs on one surface** — `html` for Page, `runs` for Slide
   (Decision 4) — rather than HTML-only with a program-side converter, which
   would require parsing HTML above the boundary (a DOM parse, illegal there,
   or regex, a security hole).
5. **`sdk/system/keyboard.ts`'s broker collapse goes to #876, not this phase**
   (Decision 6). 26 files name `keyboard.ts` in an import specifier and 11
   call `isTextInput`, most outside the editor fence; Phase 5 removes only the
   editors' dependence on the DOM path. Decision 6 carries the full breakdown
   and states what each figure counts — quote it from there, not from here.
6. **`CodeEditor` → `sdk/platform/vendors/codemirror.ts` in this phase**
   (Decision 5), consistent with the xterm/pdfjs precedent and narrowing a
   `toolkit.ts` allowlist entry — even though it is not strictly required to
   unfence any of the 18 files, and could otherwise have been deferred to
   #878.

## Where I am not confident

- **The offset↔DOM mapping for arbitrary contenteditable HTML is the hardest
  thing in this design**, and Page is the only consumer that needs the general
  case. If it proves unstable in practice — specifically if offsets drift
  across `execCommand`-driven DOM restructuring in ways the tests do not catch
  — the honest fallback is *not* a shim. It is to narrow Page's surface: keep
  `format()` on the live selection (already the plan), and replace the three
  offset consumers with narrower platform operations
  (`surface.withSavedSelection(async fn)` for the dialog case,
  `surface.findAndHighlight(query, opts)` for find,
  `surface.onEmbedClick` for embeds — all of which keep the position inside
  platform entirely). That is a smaller API, not a compatibility layer, and it
  would be a design amendment reviewed before code, not a silent retreat.
- **`execCommand`'s exact behavior inside a shadow root** is the thing most
  likely to produce a subtle diff. It works today because the editor holds
  focus and Chromium's execCommand operates on the document selection; the
  port must not change focus ordering anywhere. Every `editor.focus()` call
  that precedes an `execCommand` today must survive verbatim in
  `format()`, and that is a review checklist item, not an assumption.
- **`sheet-window.ts` at 112 diagnostics is the largest single file in the
  fence and is mostly *not* a text problem.** If stage 4 runs long, its grid
  half is a candidate to split again (grid controller / cell editor) rather
  than to rush.
