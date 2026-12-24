// What the bindings leave out of Wren, read from the declarations' own tags
// (`@wren-ts-only <reason>`, `@wren-after-release <reason>`, the tag table in
// .claude/rules/wren.md). Generation already fails on any public member it
// cannot generate, so a public member is either in Wren or tagged here with
// a reason Help shows. This pins the tagged set: adding a TypeScript-only
// member, or moving one into Wren, is a review question.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { findTaggedModules, readProgram } from "./program.ts";

const ROOT = join(import.meta.dir, "../../..");
const ir = readProgram(ROOT, findTaggedModules(ROOT));

test("each left-out declaration is named once, in its file, with a sentence for Help", () => {
  const keys = ir.leftOut.map((x) => x.key);
  expect(new Set(keys).size).toBe(keys.length);
  for (const x of ir.leftOut) {
    expect([x.key, /^[A-Z].*\.$/.test(x.reason)]).toEqual([x.key, true]);
    expect([x.key, /^sdk\/.+\.ts$/.test(x.file)]).toEqual([x.key, true]);
  }
});

test("the tags hold exactly what was ruled out of Wren, and nothing more", () => {
  const of = (kind: string) =>
    ir.leftOut
      .filter((x) => x.kind === kind)
      .map(({ key, file, reason }) => ({ key, file, reason }));
  expect(of("after-release")).toEqual([
    {
      key: "CodeEditor.getCompletions",
      file: "sdk/gui/internal/widgets/code-editor.ts",
      reason:
        "The vocabulary is a deep structure of records (symbols, members, types, edits) that Wren gives but cannot yet read back as values; Wren sets it with completions().",
    },
    {
      key: "DocumentLayout.getTabs",
      file: "sdk/gui/internal/widgets/document-layout.ts",
      reason:
        "Reading the tabs back comes to Wren after the release: a tab's dirty flag may be a live signal, which a returned value cannot carry yet.",
    },
    {
      key: "FileTile.getSpec",
      file: "sdk/gui/internal/widgets/file-tile.ts",
      reason:
        "Reading the glyph back comes to Wren after the release: a Wren result cannot yet be either a glyph name or a composite glyph.",
    },
    {
      key: "Icon.getSpec",
      file: "sdk/gui/internal/widgets/icon.ts",
      reason:
        "Wren's bindings cannot yet return a value that is either a name or a composite picture; the reader comes when they can.",
    },
    {
      key: "MarkdownView.getLook",
      file: "sdk/gui/internal/widgets/markdown-view.ts",
      reason:
        "A look's changes are a partial record (Partial of DocumentLook), which a reader cannot give Wren yet; Wren sets the look with look().",
    },
    {
      key: "SlideObjectView",
      file: "sdk/gui/internal/widgets/slide-object-view.ts",
      reason:
        "Slide's authoring surface (an object on a card in the designer) comes to Wren after the release.",
    },
    {
      key: "SlidePaintLayer",
      file: "sdk/gui/internal/widgets/slide-paint-layer.ts",
      reason:
        "Slide's authoring surface (a card's paint layer in the designer) comes to Wren after the release.",
    },
    {
      key: "Tree.getNodes",
      file: "sdk/gui/internal/widgets/tree.ts",
      reason:
        "Reading the nodes back comes to Wren after the release: the node record a program gives cannot yet also be returned as a value.",
    },
  ]);
  expect(of("ts-only")).toEqual([
    {
      key: "CodeEditor.collaboration",
      file: "sdk/gui/internal/widgets/code-editor.ts",
      reason:
        "It binds the editor to a live shared-editing document (a Yjs text). A Wren program shares a document through YoreLink's Session instead; sharing a CodeEditor that way comes with G7.3's document sharing.",
    },
    {
      key: "CodeEditor.getCollaboration",
      file: "sdk/gui/internal/widgets/code-editor.ts",
      reason:
        "It reads the editor's binding to a live shared-editing document (a Yjs text), which `collaboration` leaves out of Wren for the same reason.",
    },
    {
      key: "GlyphComposite.pixels",
      file: "sdk/platform/renderer/glyph-contract.ts",
      reason:
        "An icon given as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its glyph.",
    },
    {
      key: "IconGrid.data",
      file: "sdk/gui/internal/widgets/icon-grid.ts",
      reason:
        "The renderer needs a widget synchronously as an item enters view; a Wren worker cannot answer a widget factory during that render. Wren uses the existing tile methods.",
    },
    {
      key: "IconGrid.holdTile",
      file: "sdk/gui/internal/widgets/icon-grid.ts",
      reason:
        "A native file drag must retain its source until the browser reports drop; Wren programs do not own that host lifecycle.",
    },
    {
      key: "IconGrid.visibleTileWidget",
      file: "sdk/gui/internal/widgets/icon-grid.ts",
      reason:
        "This is a synchronous lookup for a native file drag; Wren programs use tileWidget and revealTile.",
    },
    {
      key: "Repeater.data",
      file: "sdk/gui/internal/widgets/repeater.ts",
      reason:
        "The renderer needs a row widget synchronously as it enters view; a Wren worker cannot answer a widget factory during that render. Wren uses the existing child methods.",
    },
    {
      key: "RichTextEditor.applyChange",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "The edits hold parts of a document tree, a recursive worker data structure Wren's value format cannot represent yet; Wren receives a changed document whole, through receiveHtml.",
    },
    {
      key: "RichTextEditor.checkpointState",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "It goes with applyChange, whose changes hold parts of a document tree Wren's value format cannot represent yet.",
    },
    {
      key: "RichTextEditor.historyOwner",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "The editor asks an owner for its steps at any time, also while a key is handled; a script's blocks run on the program's own thread and answer too late.",
    },
    {
      key: "RichTextEditor.loadTree",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "An admitted document tree is a recursive worker data structure; Wren loads Page content through HTML until its value format can represent that tree.",
    },
    {
      key: "RichTextEditor.onCustomLinkPolicy",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "The editor asks whether a link is allowed while it is still inserting it; a script's block answers too late.",
    },
    {
      key: "RichTextEditor.onLinkClick",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "Whether the click was handled must be answered before the editor follows the link; a script's block answers too late.",
    },
    {
      key: "RichTextEditor.onPaste",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "The paste verdict must be answered while the browser's paste is still happening; a script's block runs on the program's own thread and answers too late.",
    },
    {
      key: "RichTextEditor.receiveOver",
      file: "sdk/gui/internal/widgets/rich-text-editor.ts",
      reason:
        "The content may be a document tree, a recursive worker data structure Wren's value format cannot represent yet; Wren receives a changed document whole, through receiveHtml.",
    },
    {
      key: "TileGrid.onTileRecycle",
      file: "sdk/gui/internal/widgets/tile-grid.ts",
      reason:
        "The tile's new content must be bound before the frame presents, and a Wren block runs on a later turn.",
    },
    {
      key: "TreeNode.legend",
      file: "sdk/gui/internal/widgets/tree.ts",
      reason:
        "Pictures are recorded with recordPicture, a TypeScript-only seam (sdk/gui/canvas-surface.ts).",
    },
    {
      key: "WebView.postMessageWithTransfer",
      file: "sdk/gui/internal/widgets/web-view.ts",
      reason:
        "It hands binary buffers to the page without copying them; a script's values cross as JSON, so Wren uses postMessage.",
    },
    {
      key: "Window.getIconPixels",
      file: "sdk/gui/internal/widgets/window.ts",
      reason:
        "A window icon as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its icon with setIcon.",
    },
    {
      key: "Window.getOwner",
      file: "sdk/gui/internal/widgets/window.ts",
      reason:
        "A window reaches a Wren program only as the program's own window (a caller-supplied value), never as a result; a program's `owner()` always names its own window.",
    },
    {
      key: "Window.setIconPixels",
      file: "sdk/gui/internal/widgets/window.ts",
      reason:
        "A window icon as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its icon with setIcon.",
    },
    {
      key: "WindowFrameAppearance.iconPixels",
      file: "sdk/platform/renderer/window-frame-contract.ts",
      reason:
        "A window icon as raw pixels is for programs that produce pixels themselves (an emulator's guest windows); a Wren program names its icon with setIcon.",
    },
    {
      key: "canonicalBytes",
      file: "sdk/std/canonical.ts",
      reason:
        "Wren signs the UTF-8 bytes of Canonical.json directly; TypeScript needs a byte array helper.",
    },
  ]);
});

test("every @wren-ts-only and @wren-after-release tag is one the generator read", () => {
  // A tag on a declaration the generator never visits (a module that is not
  // a service, a private member) would be silently ignored: count the tags
  // as written, per file, against the declarations left out.
  const written = new Map<string, number>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (rel !== "sdk/wren/generated" && rel !== "sdk/wren/gen") walk(rel);
      } else if (rel.endsWith(".ts") && !rel.endsWith(".test.ts")) {
        const tags = readFileSync(join(ROOT, rel), "utf8").match(
          /(?:^\s*\*|\/\*\*)\s*@wren-(?:ts-only|after-release)\b/gm,
        );
        if (tags) written.set(rel, tags.length);
      }
    }
  };
  walk("sdk");
  const read = new Map<string, number>();
  for (const x of ir.leftOut) read.set(x.file, (read.get(x.file) ?? 0) + 1);
  const byFile = ([a]: [string, number], [b]: [string, number]) => a.localeCompare(b);
  expect(Object.fromEntries([...written].sort(byFile))).toEqual(
    Object.fromEntries([...read].sort(byFile)),
  );
});
