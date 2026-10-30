// What the Wren bindings leave out of a `@wren-service` module, and why.
// Everything else a service module exports is generated: TypeScript and Wren
// share one public API (.claude/rules/wren.md, "One public API"). Each entry
// here is either work scheduled for later or a member Wren cannot have by
// design, and says which, with the reason. Help's API Reference shows the
// reason on the member's Wren page.
//
//   "Name"          an export of a tagged module (a class or a function)
//   "Class.member"  a member TypeScript declares on Class (or a field of a
//                   value interface); `*` matches any run of characters
//
// An entry that matches nothing is a generation error (program.ts), so the
// lists only shrink. This replaced G1's temporary `g1-deferred.ts` once the
// toolkit's whole public API generated (G1.final).
//
// The same "TypeScript only by design" category also has a module form: a
// public module that is not a Wren service, for what a Wren program gets
// another way — `sdk/gui/canvas-surface.ts` (a Wren Canvas is always a
// Painter canvas), `sdk/gui/environment.ts` (`environmentOf`: Wren supplies
// the environment as caller context), `sdk/gui/desktop.ts` and
// `sdk/gui/document-history.ts` (system-owned widgets).

/** One member or export the generator leaves out, and why. */
export interface NotGenerated {
  /** `Name` or `Class.member` (`*` matches any run of characters). */
  readonly entry: string;
  /** Why, in a sentence a program's author can read in Help. */
  readonly reason: string;
}

/**
 * Scheduled after the release (Eric's decision, 2026-10-01): not in Wren yet,
 * and Wren gets them when the work lands.
 */
export const AFTER_RELEASE: readonly NotGenerated[] = [
  {
    entry: "SlideObjectView",
    reason:
      "Slide's authoring surface (an object on a card in the designer) comes to Wren after the release.",
  },
  {
    entry: "SlidePaintLayer",
    reason:
      "Slide's authoring surface (a card's paint layer in the designer) comes to Wren after the release.",
  },
];

/**
 * TypeScript only, by design: a Wren program cannot have these, and the
 * reason is in the shape of the thing, not in work left to do.
 */
export const TS_ONLY: readonly NotGenerated[] = [
  {
    entry: "canonicalBytes",
    reason:
      "Wren signs the UTF-8 bytes of Canonical.json directly; TypeScript needs a byte array helper.",
  },
  {
    entry: "IconGrid.data",
    reason:
      "The renderer needs a widget synchronously as an item enters view; a Wren worker cannot answer a widget factory during that render. Wren uses the existing tile methods.",
  },
  {
    entry: "IconGrid.visibleTileWidget",
    reason:
      "This is a synchronous lookup for a native file drag; Wren programs use tileWidget and revealTile.",
  },
  {
    entry: "IconGrid.holdTile",
    reason:
      "A native file drag must retain its source until the browser reports drop; Wren programs do not own that host lifecycle.",
  },
  {
    entry: "Repeater.data",
    reason:
      "The renderer needs a row widget synchronously as it enters view; a Wren worker cannot answer a widget factory during that render. Wren uses the existing child methods.",
  },
  {
    entry: "GlyphComposite.pixels",
    reason:
      "An icon given as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its glyph.",
  },
  {
    entry: "WindowFrameAppearance.iconPixels",
    reason:
      "A window icon as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its icon with setIcon.",
  },
  {
    entry: "Window.setIconPixels",
    reason:
      "A window icon as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its icon with setIcon.",
  },
  {
    entry: "RichTextEditor.onPaste",
    reason:
      "The paste verdict must be answered while the browser's paste is still happening; a script's block runs on the program's own thread and answers too late.",
  },
  {
    entry: "RichTextEditor.onLinkClick",
    reason:
      "Whether the click was handled must be answered before the editor follows the link; a script's block answers too late.",
  },
  {
    entry: "RichTextEditor.onCustomLinkPolicy",
    reason:
      "The editor asks whether a link is allowed while it is still inserting it; a script's block answers too late.",
  },
  {
    entry: "RichTextEditor.loadTree",
    reason:
      "An admitted document tree is a recursive worker data structure; Wren loads Page content through HTML until its value format can represent that tree.",
  },
  {
    entry: "RichTextEditor.receiveTree",
    reason:
      "A remote document tree is a recursive worker data structure; Wren receives Page collaboration through HTML until its value format can represent that tree.",
  },
  {
    entry: "CodeEditor.collaboration",
    reason:
      "It binds the editor to a live shared-editing document (a Yjs text). A Wren program shares a document through YoreLink's Session instead; sharing a CodeEditor that way comes with G7.3's document sharing.",
  },
  {
    entry: "WebView.postMessageWithTransfer",
    reason:
      "It hands binary buffers to the page without copying them; a script's values cross as JSON, so Wren uses postMessage.",
  },
];

/** Every entry of both lists, as the generator reads them. */
export const NOT_GENERATED: readonly string[] = [...AFTER_RELEASE, ...TS_ONLY].map((x) => x.entry);
