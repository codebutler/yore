// setter-readers.test.ts — every public one-value setting setter of a
// widget has a reader, and a setting can be read back and restored.
//
// The contract (a React binding relies on it: when a prop goes away it puts
// back the value the reader reported before the prop was first set):
//
//   1. A public one-value setting setter `k(value): this` on a public widget
//      class has a reader, `getK()` (or `isK()` for a boolean). A setter
//      spelled `setK(value)` pairs with `getK()`/`isK()`.
//   2. Round trip: on a freshly made widget, `w.k(w.getK())` leaves the
//      widget's retained state (`widgetKernel(w).snapshot()`) and the
//      reader's answer as they were.
//   3. Restore: for a representative value `v`, `d = w.getK(); w.k(v);
//      w.k(d)` brings the snapshot back to the fresh one, and `w.getK()`
//      reads `v` while it is set.
//
// The setters are found from source with the TypeScript AST (syntax only,
// no type checker, so it stays fast): a public, non-static method of a
// public widget class (or of a private ancestor it folds) whose return type
// is `this` and which takes exactly one (non-rest) parameter. Methods named
// `on…`/`bind…` and methods taking a callback are events and bindings, not
// settings. Everything else that is not a setting (an action, structure, a
// multi-key shorthand) is listed in EXCLUDED with its reason.

import ts from "typescript-api";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { Color } from "../std/color.ts";
import { Font } from "../std/font.ts";
import { Insets } from "../std/insets.ts";
import { RecordingRenderer, type WidgetNode } from "./widget-kernel.ts";

const GUI = dirname(new URL(import.meta.url).pathname);
const ROOT = resolve(GUI, "../..");

// --- Source enumeration -----------------------------------------------------

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (name.endsWith(".ts") && !name.endsWith(".test.ts") && !name.endsWith(".fixture.ts"))
      out.push(path);
  }
  return out;
}

interface ClassInfo {
  readonly name: string;
  readonly file: string;
  readonly extendsName: string | null;
  readonly node: ts.ClassDeclaration;
  readonly source: ts.SourceFile;
  /** Public instance readers: getters and methods that take no parameters. */
  readonly members: ReadonlySet<string>;
}

interface Setter {
  /** The class whose declaration of the method is topmost in the lineage. */
  readonly owner: string;
  readonly name: string;
  readonly parameterType: string;
  readonly optional: boolean;
  readonly file: string;
}

const isPublicMember = (member: ts.ClassElement): boolean =>
  !ts.canHaveModifiers(member) ||
  !(ts.getModifiers(member) ?? []).some(
    (m) =>
      m.kind === ts.SyntaxKind.PrivateKeyword ||
      m.kind === ts.SyntaxKind.ProtectedKeyword ||
      m.kind === ts.SyntaxKind.StaticKeyword,
  );

function readSources() {
  const files = sourceFiles(GUI);
  const sources = new Map<string, ts.SourceFile>();
  for (const file of files)
    sources.set(
      file,
      ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true),
    );
  const classes = new Map<string, ClassInfo>();
  for (const [file, source] of sources)
    for (const statement of source.statements) {
      if (!ts.isClassDeclaration(statement) || !statement.name) continue;
      const heritage = statement.heritageClauses?.find(
        (h) => h.token === ts.SyntaxKind.ExtendsKeyword,
      )?.types[0];
      const members = new Set<string>();
      for (const member of statement.members)
        if (
          (ts.isGetAccessorDeclaration(member) ||
            (ts.isMethodDeclaration(member) && member.parameters.length === 0)) &&
          ts.isIdentifier(member.name) &&
          isPublicMember(member)
        )
          members.add(member.name.text);
      // Two classes of one name would make the lineage ambiguous.
      if (classes.has(statement.name.text))
        throw new Error(`two classes named ${statement.name.text} in sdk/gui`);
      classes.set(statement.name.text, {
        name: statement.name.text,
        file,
        extendsName: heritage ? heritage.expression.getText(source) : null,
        node: statement,
        source,
        members,
      });
    }
  return { files, sources, classes };
}

const { files, sources, classes } = readSources();

/** The names a public sdk/gui/*.ts module exports, following `export *`. */
function exportedNames(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  const source = sources.get(file);
  if (!source) return [];
  const names: string[] = [];
  for (const statement of source.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const target =
        statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
          ? resolve(dirname(file), statement.moduleSpecifier.text)
          : file;
      if (!statement.exportClause) names.push(...exportedNames(target, seen));
      else if (ts.isNamedExports(statement.exportClause))
        for (const element of statement.exportClause.elements)
          if (!element.isTypeOnly) names.push((element.propertyName ?? element.name).text);
    } else if (
      ts.isClassDeclaration(statement) &&
      statement.name &&
      (ts.getModifiers(statement) ?? []).some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    )
      names.push(statement.name.text);
  }
  return names;
}

const PUBLIC_MODULES = files.filter(
  (file) => dirname(file) === GUI && !file.endsWith("-worker.ts"),
);
const publicNames = new Set(PUBLIC_MODULES.flatMap((file) => exportedNames(file)));

const lineage = (name: string): ClassInfo[] => {
  const out: ClassInfo[] = [];
  for (let info = classes.get(name); info; info = classes.get(info.extendsName ?? "")) {
    out.push(info);
    if (out.length > 40) throw new Error(`cyclic lineage at ${name}`);
  }
  return out;
};

const isWidgetClass = (name: string) => lineage(name).some((c) => c.name === "Widget");

/** Public widget classes. */
const PUBLIC_WIDGETS = [...publicNames]
  .filter((name) => classes.has(name) && isWidgetClass(name))
  .sort();

/** Every setter candidate a public widget class has, keyed `Owner.name`. */
function setterCandidates(): Map<string, Setter> {
  const found = new Map<string, Setter>();
  const visited = new Set<string>();
  for (const name of PUBLIC_WIDGETS)
    for (const info of lineage(name)) {
      if (visited.has(info.name)) continue;
      visited.add(info.name);
      for (const member of info.node.members) {
        if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;
        if (!isPublicMember(member)) continue;
        if (member.type?.kind !== ts.SyntaxKind.ThisType) continue;
        if (member.parameters.length !== 1) continue;
        const [parameter] = member.parameters;
        if (!parameter || parameter.dotDotDotToken) continue;
        const method = member.name.text;
        if (/^(on|bind)[A-Z]/.test(method)) continue;
        const parameterType = (parameter.type?.getText(info.source) ?? "").replace(/\s+/g, " ");
        if (parameter.type && containsFunctionType(parameter.type)) continue;
        // An override is the setter its topmost ancestor declares.
        const owner = topOwner(info.name, method);
        const key = `${owner}.${method}`;
        if (found.has(key)) continue;
        found.set(key, {
          owner,
          name: method,
          parameterType,
          optional: Boolean(parameter.questionToken || parameter.initializer),
          file: relative(ROOT, info.file),
        });
      }
    }
  return found;
}

function containsFunctionType(node: ts.Node): boolean {
  if (ts.isFunctionTypeNode(node)) return true;
  return ts.forEachChild(node, (child) => containsFunctionType(child) || undefined) ?? false;
}

/** The topmost class in `name`'s lineage declaring a public one-parameter
 *  `method` (a zero-parameter namesake, `Widget.pixelated()`, is another
 *  member). */
function topOwner(name: string, method: string): string {
  let owner = name;
  for (const info of lineage(name))
    if (
      info.node.members.some(
        (m) =>
          ts.isMethodDeclaration(m) &&
          ts.isIdentifier(m.name) &&
          m.name.text === method &&
          m.parameters.length === 1 &&
          isPublicMember(m),
      )
    )
      owner = info.name;
  return owner;
}

/**
 * Readers whose name does not follow the setter's, keyed `Owner.method`.
 * DockLayout's `isFloating(id)` already asks about one panel, so the
 * `floating` setting reads back as `isFloatingEnabled()`.
 */
const READER_NAMES: Record<string, string> = {
  "DockLayout.floating": "isFloatingEnabled",
};

/** The reader names a setter pairs with. */
function readerNames(method: string): string[] {
  const stem = /^set[A-Z]/.test(method) ? method.slice(3) : method;
  const cap = stem.charAt(0).toUpperCase() + stem.slice(1);
  return [`get${cap}`, `is${cap}`];
}

/** The reader a class's lineage declares for `method`, if any. */
function readerOf(owner: string, method: string): string | null {
  const named = READER_NAMES[`${owner}.${method}`];
  if (named) return lineage(owner).some((info) => info.members.has(named)) ? named : null;
  // The reader is the owner's own or an ancestor's: an override's reader is
  // the one its topmost declaration pairs with.
  for (const info of lineage(owner))
    for (const reader of readerNames(method)) if (info.members.has(reader)) return reader;
  return null;
}

const hasAncestor = (name: string, ancestor: string) =>
  lineage(name).some((info) => info.name === ancestor);

// --- Exclusions -------------------------------------------------------------

/**
 * Setter-shaped methods that are not one-value settings, keyed by the
 * declaring class (`Owner.method`), each with the reason it has no reader.
 */
const EXCLUDED: Record<string, string> = {
  // Structure: what a widget holds, not one of its settings.
  "Widget.child": "structure: adds a child; the children are not one value",
  "Widget.addChildren": "structure: adds children after the others",
  "Widget.children": "structure: adds children (it appends; it does not replace them)",
  "WidgetNode.append": "structure: adds a child",
  "WidgetNode.replaceChildren": "structure: replaces the children",
  "WidgetNode.own": "lifetime: ties a disposer to the widget",
  // Actions: they do something once.
  "WidgetNode.focus": "action: moves the keyboard focus",
  "WidgetNode.scrollIntoView": "action: scrolls the widget into view",
  "WidgetNode.setTextSelection": "action: selects text in a mounted text control",
  "WidgetNode.capturePointer": "action: captures a pointer for a drag",
  "WidgetNode.releasePointer": "action: releases a captured pointer",
  "WidgetNode.writeClipboard": "action: writes the clipboard",
  "WidgetNode.print": "action: prints the widget",
  "Widget.keyframes": "action: plays a keyframe sequence once, then restores the resting paint",
  "Widget.pulse":
    "action-like modifier with an optional duration: starts a looping animation in the one animation slot pulse, attentionPulse, marquee and backgroundPulse share",
  "Widget.attentionPulse":
    "action-like modifier with an optional duration: starts a looping animation in the shared animation slot",
  "Widget.reorderable":
    "makes the widget a reorder strip (registers it as a drop host for the session); not a value to read back",
  "Widget.reorderItem":
    "makes the widget a reorder item, wiring its drag once; its id is not a setting to restore",
  "Widget.anchored":
    "places the widget (absolute) and keeps an anchoring later moves rebase; a placement, not a value to put back",
  // Shorthands and aliases: the long form has the reader.
  "Widget.p": "alias of padding (read with getPadding)",
  "Widget.m": "alias of margin (read with getMargin)",
  "Widget.align": "alias of textAlign (read with getTextAlign)",
  "Widget.flex":
    "CSS-compatible shorthand: writes grow, shrink and basis from a string the widget does not keep",
  "Widget.display":
    "compatibility shorthand: turns into hidden and the layout mode (read with isHidden and the mode setters)",
  "Widget.grow":
    "modifier with an optional share: writes grow, shrink and basis together (a fill along the flow)",
  "Widget.growAuto": "modifier with an optional share: writes grow, shrink and basis together",
  // Grid modes: each switches the box into grid layout and clears the other
  // column forms, so putting one back cannot know the mode before.
  "Widget.gridCols": "switches the layout mode to grid and clears the other column forms",
  "Widget.gridAutoColumns": "switches the layout mode to grid and clears the other column forms",
  "Widget.gridAutoFill": "switches the layout mode to grid and clears the other column forms",
  "Widget.gridTracks": "switches the layout mode to grid and clears the other column forms",
  "Widget.gridRows": "switches the layout mode to grid; an empty list does not put the mode back",
  "Widget.gridAutoRows": "switches the layout mode to grid",
  // State looks: a Style merges into the state's look, and a Style has no
  // value shape to read back.
  "Widget.hover": "merges a Style into the hover look (it accumulates; it does not replace)",
  "Widget.parentHover": "merges a Style into the parent-hover look",
  "Widget.active": "merges a Style into the pressed look",
  "Widget.selectedStyle": "merges a Style into the selected look",
  "Widget.selectedSolid": "merges the solid look (and a Style) into the selected look",
  "Widget.focusStyle": "merges a Style into the focus look",
  "Widget.focusWithin": "merges a Style into the focus-within look",
  // --- EXCLUDED: Window, Form and the gui/toolkit controls ---
  "Button.dialog":
    "dialog-button shorthand: sets the default button, the accent face and mobile sizing together from an options record",
  "Text.labelFor":
    "relation: names the control the text labels and wires its access key; not a value to put back",
  "Text.divider": "look modifier: draws a hairline under the text (a bottom border in that colour)",
  "Window.addCommand": "structure: adds a command to the window's set",
  "Window.removeCommand": "structure: removes a command from the window's set",
  "Window.addToolbarItem": "structure: offers a toolbar item under its id",
  "Window.addPaletteSearch": "structure: adds a search to the command palette",
  "Window.openCommandPalette": "action: opens the command palette",
  "Window.appearance":
    "multi-field merge: sets the frame fields given and leaves the rest; each field has its own setter and reader (setIcon/getIcon, setTaskLabel/getTaskLabel, setIconPixels/getIconPixels)",
  "Window.setGeometry":
    "frame command: moves and sizes the shown frame by the fields given (read with getLeft, getTop, getWidth and getHeight)",
  "Input.numeric":
    "shorthand: makes the field a number field and sets its bounds together (read with getType and getNumericBounds)",
  "Listbox.openOverlay": "action: opens the listbox on the desktop's floating layer",
  "Listbox.rows": "structure: replaces the rows (the listbox owns them)",
  "SearchField.trailing": "structure: adds a widget after the clear button",
  "TableHeaderCell.dataHeader":
    "look modifier: draws the cell as a data grid's column header (the argument picks the sortable look); there is no plain-header value to put back",
  // --- EXCLUDED: Editors and documents ---
  "AddressField.edit":
    "action: starts typing (with this text selected); isEditing reads whether typing is under way",
  "CodeEditor.doc": "alias of setValue (read with getValue)",
  "CodeEditor.commandLine":
    "turning it on also gives the editor the text field's border and a height that follows its lines; turning it off leaves them, so it cannot be put back",
  "CodeEditor.labelNextEdit": "names the next edit for undo; the edit uses it up",
  "CodeEditor.insertAtCursor": "action: types text at the caret",
  "CodeEditor.appendLine": "action: adds a line at the end",
  "CodeEditor.replaceAll": "action: replaces the whole text as one undoable edit",
  "Console.appendEntries": "structure: adds entries to the transcript",
  "EngineSurface.load": "action: loads an address in the engine (the first load starts it)",
  "HistoryPanel.setPreview":
    "structure: shows a widget the panel then owns and disposes when it is replaced",
  "MarkdownView.virtualizeIn":
    "attaches the view to a scrolling ancestor (subscribes to its scroll and size); a link to another widget, not a value",
  "PdfPages.open": "action: opens a document's bytes",
  "PdfPages.password": "action: answers a password request",
  "PdfPages.jumpToPage": "action: shows a page at once (getPage reads the page in view)",
  "PdfPages.find": "action: searches every page and reports the matches through onFindResults",
  "PdfPages.showMatch": "action: shows one of the matches onFindResults listed",
  "RichTextEditor.select": "action: selects a range of the mounted text (selection reads it)",
  "RichTextEditor.textColor": "action: colours the selection",
  "RichTextEditor.revealHighlight": "action: scrolls a marked range into view",
  "RichTextEditor.setEmbedSelected":
    "action: selects an embed in the mounted text (selectedEmbed reads it)",
  "ShareStatus.document":
    "follows a document's sharing (subscribes to its changes and wires the click); a link to the document, not a value",
  "ShareStatus.show":
    "action: shows the chip for a session; clear hides it, and the text is derived, not kept",
  "Slide.navigatePresentation": "action: moves a running presentation to a card",
  "SlideObjectView.editing":
    "enters or leaves in-place editing; leaving commits the edit (onTextEdit fires before it returns), so it is an action",
  "SlidePaintLayer.configure":
    "gives the layer its whole state at once (tool, colour, size, paint); the program keeps the state it gave and bindState follows it",
  "TerminalSurface.write": "action: writes bytes to the terminal",
  "TerminalSurface.scrollToLine": "action: scrolls to a line",
  "WebView.postMessage": "action: posts a message to the page",
  // --- EXCLUDED: Layouts, designers and file views ---
  "Artboard.surface": "structure: places the surface widget in the stage (a slot)",
  "Artboard.resizable":
    "builds and wires the resize handles (child widgets) with these options, and noResize() removes them; a null form would change what Wren's zero-argument resizable() means, and @wren-type cannot name the options record",
  "ColumnBrowser.revealItem": "action: scrolls an entry's row into view",
  "DataTable.design":
    "a designer's shorthand: writes the columns, the storage key and (a static table's) rows together (read with getColumns and getData)",
  "DataTable.persist":
    "binds the columns' order, widths and sorting to a storage key and loads what is stored there; not a value to put back",
  "DesignSurface.overlay":
    "structure: places a mode layer widget the surface owns and disposes when it is replaced",
  "DockLayout.panel": "structure: declares a panel (declaring one id twice throws)",
  "DockLayout.configurePanel":
    "updates one declared panel's header, named by id; not a value of the layout",
  "DockLayout.center": "structure: places the work area widget (a slot)",
  "DockLayout.show": "action: shows the panel with this id",
  "DockLayout.close": "action: closes the panel with this id",
  "DockLayout.toggle": "action: shows or closes the panel with this id",
  "DockLayout.activatePanel": "action: brings the panel with this id to the front of its group",
  "DockLayout.unpin": "action: docks an auto-hidden panel back where it was",
  "DockLayout.dock": "action: docks a floating or auto-hidden panel",
  "DockLayout.saveLayout": "action: saves the arrangement under a name",
  "SplitView._forceCompact":
    "a DockLayout's own switch for the split it lays its phone screens out in, read back as whether the split is compact",
  "SplitView._forwardLabel":
    "a DockLayout's own label for the forward bar of the split it lays its phone screens out in; the layout keeps the value (getCenterLabel)",
  "DockLayout.applyLayout": "action: applies a saved arrangement",
  "DockLayout.deleteLayout": "action: deletes a saved arrangement",
  "DocumentLayout.emptyState":
    "structure: places the widget shown with no tabs, which the layout owns and disposes when it is replaced",
  "DocumentLayout.trailing":
    "structure: pins a widget at the end of the focused group's strip, disposing the one before",
  "DocumentLayout.arrange":
    "applies an arrangement to the current tabs once (read the arrangement with value())",
  "DocumentLayout.moveTabToNewWindow": "action: tears a tab off into a window of its own",
  "DocumentLayout.focusGroup": "action: moves the focus to the neighbouring group",
  "IconGrid.group": "structure: starts a labelled group that later tiles join",
  "IconGrid.iconTile": "structure: adds a tile",
  "Surface.open": "action: opens the surface in an environment",
  "Popover.openOverlay": "action: opens the popover in an environment",
  "ToolPalette.options": "structure: places the options widget, disposing the one before",
  "Tree.expand": "action: opens one branch (the open branches are read with getExpanded)",
  "Tree.sortable":
    "turns on drag-to-reorder with these options; a null form would change what Wren's zero-argument sortable() means, and @wren-type cannot name the options record",
  // --- EXCLUDED: Lists, values, pictures and media ---
  "AssistantCharacter.gesture":
    "action: plays a gesture once (a keyframe sequence that ends in the resting pose); null stops it",
  "MediaPlayer.seek": "action: moves the playhead; the time is the player's own to report",
  "Badge.dot":
    "shorthand: makes the badge a round light (its text, size, radius, padding and background together)",
  "Repeater.virtual":
    "turns windowing on, a mode with no off switch; its size estimate reads back with getEstimatedRowSize",
  "ListViewRow.leading": "structure: puts a child widget in the row's leading slot",
  "ListViewRow.trailing": "structure: puts a child widget in the row's trailing slot",
  "MeshView.obj":
    "loads geometry from a Wavefront file, one of three geometry sources (obj, mesh, bezierPatches); the view keeps the geometry, not the file",
  "Progress.control":
    "the raw control state (a public override of the kernel's control); the progress settings are value, min and max",
  "Slider.control":
    "the raw control state (a public override of the kernel's control); the slider settings are value, min, max, step and the rest",
  "Progress.fraction": "another spelling of value, as a fraction of the range (read with getValue)",
  "Slider.vertical": "shorthand for orientation (read with getOrientation)",
};

/**
 * Settings that have a reader but whose round trip cannot leave the retained
 * state exactly as it was without changing what an existing argument means,
 * each with the reason. The snapshot comparisons are skipped for them; the
 * reader must still read a value back while it is set and the starting value
 * after it is put back. An entry with `classes` waives only those classes;
 * one with `unchecked` skips the check entirely (a reader that reads
 * something other than what the setter stores, such as a laid-out size).
 */
const NO_ROUND_TRIP: Record<
  string,
  | string
  | {
      readonly classes?: readonly string[];
      readonly unchecked?: true;
      readonly reason: string;
    }
> = {
  "Widget.text":
    'getText reads "" with no text, and "" is a caption (a checkbox with an empty label is a compound control); its type cannot say "none"',
  "Widget.top": "getTop reads pixels (0 when unset), and top(0) is an offset, where unset is auto",
  "Widget.left":
    "getLeft reads pixels (0 when unset), and left(0) is an offset, where unset is auto",
  "Widget.width": {
    unchecked: true,
    reason:
      "getWidth reads the laid-out width (0 until laid out), and width() makes the axis Fixed",
  },
  "Widget.height": {
    unchecked: true,
    reason:
      "getHeight reads the laid-out height (0 until laid out), and height() makes the axis Fixed",
  },
  "Widget.widthSizing":
    "sizing resolves into width, min/max, grow, shrink, basis and alignSelf, keys other setters write too; clearing it cannot know which to put back",
  "Widget.heightSizing":
    "sizing resolves into height, min/max, grow, shrink, basis and alignSelf, keys other setters write too",
  "Widget.padding":
    "getPadding reads 0 where none was set, and padding(0) removes a control's own padding (a Button's)",
  "Widget.padX":
    "getPadX reads the effective padding (the look's where none was set); putting it back sets it explicitly",
  "Widget.padY":
    "getPadY reads the effective padding (the look's where none was set); putting it back sets it explicitly",
  "Widget.font":
    "typography inherits: getFont reads the default face where none was set, and a Font cannot say inherit",
  "Widget.textAlign":
    'typography inherits: getTextAlign reads "left" where none was set, which beats an inherited alignment',
  "Widget.lineHeight":
    "typography inherits: getLineHeight reads 0 (normal) where none was set, which beats an inherited line height",
  "Widget.nowrap":
    "whitespace inherits: nowrap(false) is an explicit wrap that beats an inherited nowrap",
  "Widget.selected":
    "isSelected reads false where none was set, and selected(false) tells screen readers a selectable item is not selected",
  "Widget.pressed":
    "isPressed reads false where none was set, and pressed(false) tells screen readers a toggle is off",
  "Widget.pointerEnabled":
    'pointer events inherit: pointerEnabled(true) is an explicit "auto" that beats a parent\'s "none" (getPointerEvents reads null for unset)',
  "Widget.draggable":
    "turning dragging on wires the pointer handler once; turning it off leaves the (inert) handler",
  "IconGrid.arrowKeys":
    "turning the keys on wires the key handler once; turning them off leaves the (inert) handler, which claims no key",
  "TextArea.completions":
    "the first words offered wire the key and focus handlers once; an empty list leaves the (inert) handlers, which offer nothing and claim no key",
  "ColumnBrowser.arrowKeys":
    "turning the keys on wires the key handler and makes a Tab stop once; turning them off leaves the (inert) handler, which claims no key",
  "IconGrid.fileTiles":
    "getFileTiles reads [] for tiles added one by one, and fileTiles([]) removes every tile",
  "Widget.items":
    'getItems reads "stretch" (or the look\'s alignment) where none was set; putting it back stores it explicitly, which lays out the same',
  "Widget.justify":
    'getJustify reads "start" (or the look\'s) where none was set; putting it back stores it explicitly, which lays out the same',
  "Widget.gap":
    "getGap reads 0 (or the look's gap) where none was set; putting it back stores it explicitly, which lays out the same",
  "Widget.verticalAlignment":
    'getVerticalAlignment reads "top" (or the look\'s) where none was set; putting it back stores it explicitly, which lays out the same',
  "Widget.rounded":
    "getRounded reads the look's radius (0 for none) where none was set; putting it back stores it explicitly, which draws the same",
  "Widget.opacity":
    "getOpacity reads 1 where none was set; opacity(1) stores it explicitly, which draws the same",
  "Widget.ellipsis":
    "isEllipsis reads false where none was set; ellipsis(false) is stored, and typography inherits, so it beats an inherited ellipsis",
  "Widget.visible":
    "isVisible reads true where none was set; visible(true) stores hidden false, which shows the same (see hidden)",
  "Widget.setHidden":
    "isHidden reads false where none was set; setHidden(false) stores hidden false, which shows the same (see hidden)",
  "Widget.hidden":
    "isHidden reads false where none was set; hidden(false) is stored as a value the renderers patch (shown again), which shows the same",
  "Widget.enabled":
    "isEnabled reads true where none was set; enabled(true) is stored as a value the renderers and controls patch, which behaves the same",
  "Widget.tooltip":
    'getTooltip reads "" where none was set; tooltip("") stores an empty tooltip, which shows none',
  "Widget.controlId":
    'getControlId reads "" where none was set; controlId("") stores an empty id, which names nothing',
  // --- NO_ROUND_TRIP: Window, Form and the gui/toolkit controls ---
  "Button.menu":
    "the press and key handlers that open a menu are wired once, for the button's life; menu(null) leaves them, inert, and clears the popup semantics",
  "Window.setHeight": {
    unchecked: true,
    reason:
      "setHeight sizes the frame and getHeight reads the content area, which is the frame less its chrome",
  },
  "Window.owner": {
    unchecked: true,
    reason:
      "getOwner reads the owner window, a widget whose tree refers back to itself, which a snapshot cannot hold",
  },
  "TextControl.value":
    'getValue reads "" where none was set; value("") stores an empty text, which is the same empty field',
  "TextControl.setValue":
    'getValue reads "" where none was set; setValue("") stores an empty text, which is the same empty field',
  "TextControl.placeholder":
    'getPlaceholder reads "" where none was set; placeholder("") stores an empty hint, which shows none',
  "TextControl.readOnly":
    "isReadOnly reads false where none was set; readOnly(false) stores it explicitly, which edits the same",
  "Input.password":
    'isPassword reads false where none was set; password(false) stores the "text" type, a plain field the same as none',
  "Input.secret":
    "isSecret reads false where none was set; secret(false) stores it explicitly, which marks nothing",
  "Box.flow":
    'getFlow reads "free" where none was set; flow("free") stores the block layout mode, which places children the same',
  "Box.bordered":
    "isBordered reads false where none was set; bordered(false) stores an explicit zero-width border, which draws none",
  "Text.borderColor":
    "getBorderColor reads null where none was set; borderColor(null) stores an explicit zero-width border (noBorder), which draws none",
  "Text.format":
    'format re-shows the text, which stores "" as the text where a fresh Text has none (no text either way)',
  "Text.useMnemonic":
    'useMnemonic re-shows the text, which stores "" as the text where a fresh Text has none (no text either way)',
  "Text.style":
    'style("body") stores the body style\'s (empty) typography where a fresh Text has none, which draws the same',
  "Sidebar.empty":
    "empty() lays out the empty note it shows, which leaves the list's positioning set after the note is put back",
  "TabbedPane.empty":
    "empty() lays out the empty note it shows, which leaves the pane's positioning set after the note is put back",
  "Window.releaseKeysWhenInactive":
    "turning it on listens to the window's keys once, for its life; turning it off leaves the (inert) listener",
  // --- NO_ROUND_TRIP: Editors and documents ---
  "CodeEditor.setValue":
    "every document the program writes is counted (documentWrites), the one put back too",
  "CodeEditor.breakpoints":
    "every list the program writes is counted (breakpointWrites), the one put back too",
  "CodeEditor.setSelection": {
    unchecked: true,
    reason:
      "setSelection moves the mounted editor's caret and getSelection reads it (1:1 before it mounts); the caret is not retained state",
  },
  "ImageDiffView.mode": {
    unchecked: true,
    reason:
      "getMode reads how the pictures show: a mode the value does not offer shows side by side, so with no pictures it reads side by side whatever was asked",
  },
  "PdfPages.page": {
    unchecked: true,
    reason:
      "page scrolls to a page of the open document and getPage reads the page in view, so with no document it reads 0",
  },
  "RichTextEditor.setHtml":
    'getHtml reads "" before any content; setHtml("") keeps an empty document to load, which loads nothing',
  "RichTextEditor.setDocument": {
    unchecked: true,
    reason:
      "setDocument and getDocument talk to the mounted editor's document; an editor that is not on screen has none",
  },
  "RichTextEditor.setEditable":
    "isEditable reads true where none was set; setEditable(true) stores readOnly false, which edits the same",
  "RichTextEditor.allowedLinkSchemes":
    "the first non-empty allowedLinkSchemes() wires the url-policy listener; restoring [] keeps the listener and allows no custom schemes",
  "RichTextEditor.pastePolicy":
    "the first non-null pastePolicy() wires the paste listener; restoring null keeps the listener and defers to the editor default",
  // --- NO_ROUND_TRIP: Layouts, designers and file views ---
  "Segmented.empty":
    'the first note set gives the control the positioned box its note overlays; putting back "" hides the note and leaves the box, which lays out the same',
  "ToolPalette.empty":
    'the first note set gives the palette the positioned box its note overlays; putting back "" hides the note and leaves the box, which lays out the same',
  "TileGrid.keys":
    "the first keys() builds the scrolling window (its column layout, padding and spacer), which stays built; an empty list shows the same nothing",
  "DockLayout.panelNames": {
    unchecked: true,
    reason:
      "panelNames declares panels (it adds; it never removes one), so putting back the empty list leaves the panels it declared",
  },
  // --- NO_ROUND_TRIP: Lists, values, pictures and media ---
  "Progress.value":
    "getValue reads the minimum while the value is unknown (isIndeterminate); putting that back makes the bar determinate",
  "Slider.pageStep":
    "getPageStep reads a tenth of the range where none was set; putting it back stores it explicitly, which steps the same",
  "Slider.orientation":
    'getOrientation reads "horizontal" where none was set; putting it back stores it explicitly, which lays out the same',
  "Slider.min":
    "raising the minimum moves the value up to it, and lowering it again does not move the value back",
  "Slider.marks":
    "getMarks reads an empty list where none were set; putting it back stores it, which draws the same",
  "Slider.valueScale":
    "getValueScale reads an empty (linear) scale where none was set; putting it back stores it, which maps the same",
  "Canvas.animate":
    "animate(false) makes the canvas's painting (following its frames and size) where a fresh canvas has none; it draws the same",
  "Image.fit":
    'getFit reads "contain" where none was set; putting it back stores it explicitly, which draws the same',
  "Repeater.empty":
    "a placeholder makes the list a positioned box for it, and an empty placeholder leaves it positioned, which lays out the same",
  "Repeater.direction":
    'direction("row") lays the rows across (its own alignment and scrolling), and "column" does not take those back, which lays out the same as a fresh column',
  "Icon.name":
    'getName reads "" while the icon is a composed picture, and name("") makes it a small symbol with no name',
  "Repeater.rowsSelectable":
    "isRowsSelectable reads false where none was set; rowsSelectable(false) stores the list's role, focus stop and focus look explicitly",
};

/** How much of the check of `key` is waived for `className`. */
function waived(key: string, className: string): "none" | "snapshot" | "all" {
  const entry = NO_ROUND_TRIP[key];
  if (entry === undefined) return "none";
  if (typeof entry === "string") return "snapshot";
  if (entry.classes && !entry.classes.includes(className)) return "none";
  return entry.unchecked ? "all" : "snapshot";
}

// --- Instances --------------------------------------------------------------

type AnyWidget = WidgetNode & Record<string, unknown>;
type WidgetClass = new (...args: never[]) => WidgetNode;

/** Classes whose constructor needs arguments (or is not public). */
const FACTORIES: Record<string, (c: Record<string, WidgetClass>) => WidgetNode> = {
  // --- FACTORIES: Window, Form and the gui/toolkit controls ---
  // A window's frame commands (its icon, task label, owner, visibility)
  // need a mounted frame: these mount on a recording renderer that keeps
  // the frame's place, so a move reads back.
  ...((Recording: typeof RecordingRenderer) => {
    class FrameRenderer extends Recording {
      #frame = { left: 0, top: 0, width: 320, height: 240 };
      override command(
        tree: Parameters<InstanceType<typeof Recording>["command"]>[0],
        command: Parameters<InstanceType<typeof Recording>["command"]>[1],
      ): ReturnType<InstanceType<typeof Recording>["command"]> {
        if (command.type === "window-frame") {
          const frameCommand = command.command;
          if (frameCommand.type === "read-frame")
            return { type: "window-frame", result: { type: "frame", frame: { ...this.#frame } } };
          if (frameCommand.type === "set-geometry")
            for (const key of ["left", "top", "width", "height"] as const) {
              const value = frameCommand.geometry[key];
              if (typeof value === "number") this.#frame[key] = value;
            }
        }
        return super.command(tree, command);
      }
    }
    const mounted = (name: string) => (c: Record<string, WidgetClass>) => {
      const win = new (c[name] as unknown as new () => WidgetNode)();
      widgetKernel(win).mount(new FrameRenderer(), "desktop");
      return win;
    };
    return { Window: mounted("Window") };
  })(RecordingRenderer),
  // A listbox is made by openListbox in an environment, hung from a field,
  // with two rows.
  Listbox: await (async () => {
    const { openListbox, Text } = await import("./toolkit.ts");
    const { recordingEnvironment } = await import("./test-environment.ts");
    return () =>
      openListbox({ anchor: new Text("field") }, recordingEnvironment().environment).rows([
        new Text("a"),
        new Text("b"),
      ]);
  })(),
  // --- FACTORIES: Editors and documents ---
  // A stack of five cards, so activeCard has cards to move between.
  Slide: (c) =>
    new (c.Slide as unknown as new () => WidgetNode & {
      document(document: unknown): WidgetNode;
    })().document({
      version: 1,
      width: 640,
      height: 400,
      backgrounds: [{ id: "bg", objects: [] }],
      cards: ["a", "b", "c", "d", "e"].map((id) => ({
        id,
        backgroundId: "bg",
        transition: "none",
        objects: [],
      })),
    }),
  // --- FACTORIES: Layouts, designers and file views ---
  // A file tile is made by its icon grid (its constructor is private).
  FileTile: (c) =>
    new (c.IconGrid as unknown as new () => {
      fileTile(opts: { id: string; title: string }): WidgetNode;
    })().fileTile({ id: "f", title: "Notes.txt" }),
  // A window frame preview is made by its artboard (its constructor is private).
  WindowFramePreview: (c) =>
    new (c.Artboard as unknown as new () => { windowFrame(): WidgetNode })().windowFrame(),
  // A mode to switch to (a layout knows only the modes it was made with).
  DockLayout: (c) => {
    const Dock = c.DockLayout as unknown as new (options?: {
      modes?: Record<string, unknown>;
    }) => WidgetNode & { value(): unknown };
    return new Dock({ modes: { run: new Dock().value() } });
  },
  // Tabs for activeTab to show, tiles for value to select.
  DocumentLayout: (c) =>
    new (c.DocumentLayout as unknown as new () => WidgetNode & {
      tabs(list: readonly { id: string; title: string }[]): WidgetNode;
    })().tabs([
      { id: "a", title: "A" },
      { id: "b", title: "B" },
    ]),
  IconGrid: (c) => {
    type Grid = WidgetNode & {
      iconTile(opts: { id: string; icon: string; label: string }): Grid;
    };
    return new (c.IconGrid as unknown as new () => Grid)()
      .iconTile({ id: "a", icon: "px-file", label: "A" })
      .iconTile({ id: "b", icon: "px-file", label: "B" });
  },
  Segmented: (c) =>
    new (c.Segmented as unknown as new (
      options: readonly { value: string; label: string }[],
    ) => WidgetNode)([
      { value: "a", label: "A" },
      { value: "b", label: "B" },
    ]),
  // --- FACTORIES: Lists, values, pictures and media ---
  // A composed picture: its metrics, artwork, shadow and badges are its own.
  Icon: (c) =>
    new (c.Icon as unknown as new (spec: string, options: object) => WidgetNode)("folder", {
      box: 32,
      icon: 24,
    }),
  // A range, so a value can be set inside it.
  SeekBar: (c) =>
    new (c.SeekBar as unknown as new () => WidgetNode & {
      setMax(max: number): WidgetNode;
    })().setMax(100),
  // Rows, so a row can be picked.
  ListView: (c) =>
    new (c.ListView as unknown as new (items: readonly object[]) => WidgetNode)([
      { id: "a", label: "Alpha" },
      { id: "b", label: "Beta" },
    ]),
  Repeater: (c) =>
    new (c.Repeater as unknown as new () => WidgetNode & {
      rowKeys(keys: readonly string[]): WidgetNode;
    })().rowKeys(["a", "b"]),
  Select: (c) =>
    new (c.Select as unknown as new () => WidgetNode & {
      rowKeys(keys: readonly string[]): WidgetNode;
    })().rowKeys(["a", "b"]),
};

/** Widget-declared setters run on these (a plain box and recipe-bearing controls). */
const WIDGET_SAMPLES = ["Box", "Button", "Input", "Checkbox", "Select", "Text"];

/** Representative non-default values, where the parameter type alone does not say. */
const VALUES: Record<string, { readonly value: unknown; readonly reads?: unknown }> = {
  "Widget.editOperations": { value: ["copy", "select-all"] },
  "SplitView.mobileBehavior": { value: "stack" },
  "ListDetail.mobileBehavior": { value: "stack" },
  "SplitView.phoneCommands": { value: ["reply", "delete"] },
  "ListDetail.phoneCommands": { value: ["reply", "delete"] },
  "Widget.role": { value: "list" },
  "Widget.checkedState": { value: true },
  "Widget.floatSide": { value: "left" },
  "Widget.clearFloats": { value: "both" },
  "Widget.alignSelf": { value: "end" },
  "Widget.alignContent": { value: "between" },
  "Widget.shrink": { value: 2 },
  "Widget.overflow": { value: "hidden" },
  "Widget.overflowY": { value: "auto" },
  "Widget.inset": { value: 4 },
  "Widget.right": { value: 6, reads: { unit: "px", value: 6 } },
  "Widget.bottom": { value: 6, reads: { unit: "px", value: 6 } },
  "Widget.w": { value: 120, reads: { unit: "px", value: 120 } },
  "Widget.h": { value: 40, reads: { unit: "px", value: 40 } },
  "Widget.minW": { value: 30, reads: { unit: "px", value: 30 } },
  "Widget.minH": { value: 30, reads: { unit: "px", value: 30 } },
  "Widget.maxW": { value: 300, reads: { unit: "px", value: 300 } },
  "Widget.maxH": { value: 300, reads: { unit: "px", value: 300 } },
  "Widget.padT": { value: 5 },
  "Widget.padB": { value: 5 },
  "Widget.padL": { value: 5 },
  "Widget.padR": { value: 5 },
  "Widget.padTSafeArea": { value: 4 },
  "Widget.padBSafeArea": { value: 4 },
  "Widget.margin": { value: new Insets(1, 2, 3, 4) },
  "Box.borderColor": { value: Color.accent },
  "Box.borderEdges": { value: "top" },
  "Box.scrolling": { value: "vertical" },
  "Preview.letter": { value: "41" },
  "Sidebar.groups": { value: [{ items: [{ id: "inbox", label: "Inbox", badgeCount: 3 }] }] },
  "Widget.padding": { value: new Insets(2, 4, 6, 8) },
  "Widget.marginX": { value: 6 },
  "Widget.marginY": { value: 6 },
  "Widget.mT": { value: 6 },
  "Widget.mR": { value: 6, reads: { unit: "px", value: 6 } },
  "Widget.mL": { value: 6, reads: { unit: "px", value: 6 } },
  "Widget.mB": { value: 6 },
  "Widget.colSpan": { value: 2 },
  "Widget.resize": { value: "both" },
  "Widget.aspectRatio": { value: 1.5 },
  "Widget.z": { value: 3 },
  "Widget.sticky": { value: 8 },
  "Widget.lineAlign": { value: "middle" },
  "Widget.flexWrap": { value: "wrap" },
  "Widget.shadows": {
    value: [{ color: Color.accent, offsetX: 0, offsetY: 2, blur: 8, spread: 0 }],
  },
  "Widget.rotate": { value: 30 },
  "Widget.rotateY": { value: 30 },
  "Widget.colorScheme": { value: "dark" },
  "Widget.visibility": { value: "hidden" },
  "Widget.brightness": { value: 1.4 },
  "Widget.backdropBlur": { value: 6 },
  "Widget.size": { value: 19, reads: { unit: "px", value: 19 } },
  "Widget.weight": { value: "bold" },
  "Widget.letterSpacing": { value: 0.1 },
  "Widget.wordBreak": { value: "break-all" },
  "Widget.italic": { value: true },
  "Widget.cursor": { value: "crosshair" },
  "Widget.pointerEvents": { value: "none" },
  "Widget.imageRendering": { value: "pixelated" },
  "Widget.objectFit": { value: "cover" },
  "Widget.willChange": { value: "transform" },
  "Widget.mask": { value: "img/mask.svg" },
  "Widget.tabIndex": { value: 2 },
  "Widget.background": { value: Color.accent },
  "Widget.foreground": { value: Color.danger },
  "Widget.tag": { value: { note: "kept" } },
  "Widget.dragData": { value: "card 7" },
  "Widget.dropFilter": { value: "files" },
  "Widget.text": { value: "hello" },
  "Widget.widthSizing": { value: "fill", reads: { mode: "fill" } },
  "Widget.heightSizing": { value: "hug", reads: { mode: "hug" } },
  "Widget.top": { value: 6 },
  "Widget.left": { value: 6 },
  "Widget.font": { value: new Font("", 14, true, false, false) },
  "Widget.lineHeight": { value: 1.5 },
  // --- VALUES: Window, Form and the gui/toolkit controls ---
  "Box.flow": { value: "row" },
  "Text.borderColor": { value: Color.accent },
  "SearchField.borderColor": { value: Color.accent },
  "Text.format": { value: "markdown" },
  "Button.look": { value: "icon" },
  "Button.menu": { value: new (await import("./toolkit.ts")).Menu() },
  "Text.style": { value: "caption" },
  "Box.gridRowSizes": { value: "1 2" },
  "Frame.look": { value: "panel" },
  "Frame.frameColor": { value: Color.danger },
  "Input.numericBounds": { value: { min: 1, max: 9, step: 2 } },
  "Listbox.highlight": { value: 1 },
  "Sidebar.itemLabels": { value: ["one", "two"] },
  "TabbedPane.tabLabels": { value: ["one", "two"] },
  "TabbedPane.value": { value: "sample" },
  "RichTextEditor.allowedLinkSchemes": { value: ["page", "mail"] },
  "RichTextEditor.handledLinkSchemes": { value: ["page", "mail"] },
  "RichTextEditor.pastePolicy": {
    value: {
      mode: "html",
      plainTextOnShift: true,
      unwrapLinkSchemes: ["page"],
      requireEditable: true,
    },
  },
  "RichTextEditor.keyPolicy": {
    value: [{ key: "Backspace", when: "embed-selected", response: "prevent-default" }],
  },
  "Window.pageSetup": { value: { orientation: "landscape" } },
  "Window.undoHistory": { value: new (await import("./undo-history.ts")).UndoHistory() },
  "Window.titleCommands": { value: ["save", "separator"] },
  "Window.setToolbarEntries": { value: ["bold", "separator"] },
  "Window.setToolbarLabels": { value: "icons-and-text" },
  "Window.setIconPixels": {
    value: { width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) },
  },
  "Window.owner": { value: new (await import("./toolkit.ts")).Window() },
  "Window.startPosition": { value: "center" },
  "Window.initialFocus": { value: new (await import("./toolkit.ts")).Button("OK") },
  "Window.setPaperAppearance": {
    value: {
      colorId: "yellow",
      palette: {
        accent: { rgb: [200, 168, 0], opacity: 1 },
        paper: { rgb: [255, 248, 196], opacity: 1 },
        ink: { rgb: [74, 59, 0], opacity: 1 },
        lineColor: { rgb: [200, 168, 0], opacity: 0.25 },
        thumb: { rgb: [200, 168, 0], opacity: 1 },
      },
    },
  },
  // --- VALUES: Editors and documents ---
  "AddressField.crumbs": { value: [{ label: "Home", address: "/Home" }, { label: "Docs" }] },
  "AddressField.completions": { value: [{ address: "/Home/Docs", label: "Docs" }] },
  "CodeEditor.language": { value: "wren" },
  "CodeEditor.completions": {
    value: { symbols: [{ name: "System", kind: "class", members: [] }] },
  },
  "CodeEditor.contextCompletions": {
    value: {
      line: 1,
      col: 1,
      inString: true,
      exclusive: false,
      options: [{ label: "left", kind: "value" }],
    },
  },
  "CodeEditor.diagnostics": {
    value: [{ line: 1, message: "Unknown name", severity: "error" }],
  },
  "CodeEditor.separators": { value: [3, 9] },
  "CodeEditor.breakpoints": { value: [2] },
  "CodeEditor.testMarks": { value: [{ line: 1, status: "pass" }] },
  "CodeEditor.executionLine": { value: 4 },
  "CodeEditor.dataTip": { value: { line: 1, col: 2, text: "3" } },
  "CodeEditor.foldRanges": { value: [{ from: 1, to: 4 }] },
  "CodeEditor.signatureHelp": {
    value: {
      line: 1,
      col: 5,
      signatures: [{ label: "f(a)", parameters: [{ start: 2, end: 3 }] }],
      active: 0,
      activeParameter: 0,
    },
  },
  "CodeEditor.highlights": { value: [{ line: 1, col: 1, endCol: 4, kind: "read" }] },
  "CodeEditor.semanticTokens": {
    value: [{ line: 1, col: 1, endCol: 4, type: "class", modifiers: [] }],
  },
  "CodeEditor.inlayHints": { value: [{ line: 1, col: 3, kind: "type", label: "Num" }] },
  "CodeEditor.codeActions": { value: [1] },
  "CodeEditor.collaboration": { value: "doc-1" },
  "Console.setHistory": { value: ["1 + 1", "System.print(2)"] },
  "EngineSurface.engine": { value: "doom" },
  "ImageDiffView.value": {
    value: {
      expected: null,
      actual: { width: 1, height: 1, rgba: [0, 0, 0, 255], png: [] },
      diff: null,
      differing: 0,
    },
  },
  "MarkdownView.document": {
    value: { blocks: [{ type: "paragraph", runs: ["Hello"] }] },
  },
  "MarkdownView.look": { value: { maxWidth: 480 } },
  "MarkdownView.resources": {
    value: [{ key: "figure:0", state: "ready", source: "blob:x" }],
  },
  "PdfPages.fit": { value: "page" },
  "Sheet.document": {
    value: { version: 1, cells: {}, cols: { "1": 120 }, rows: {}, images: [] },
  },
  "Sheet.activeCell": { value: { col: 2, row: 3 } },
  "Sheet.selection": { value: { start: { col: 1, row: 1 }, end: { col: 2, row: 2 } } },
  "Slide.document": {
    value: {
      version: 1,
      width: 320,
      height: 200,
      backgrounds: [{ id: "bg", objects: [] }],
      cards: [{ id: "only", backgroundId: "bg", transition: "none", objects: [] }],
    },
  },
  "Slide.mode": { value: "present" },
  "WebView.source": { value: "https://example.com/" },
  "WebView.sandbox": { value: { scripts: true } },
  // --- VALUES: Layouts, designers and file views ---
  "Artboard.surfaceSize": { value: { width: 120, height: 80 } },
  "Artboard.surfaceInsets": { value: { left: 2, top: 20, right: 2, bottom: 2 } },
  "ColumnBrowser.columns": { value: [{ id: "root", label: "Root", items: [] }] },
  "ColumnBrowser.selectedItems": { value: ["x"] },
  "DataTable.columns": { value: [{ id: "name", header: "Name" }] },
  "DataTable.data": { value: [{ id: "r1", cells: ["one"] }] },
  "DesignSurface.surfaceSize": { value: { width: 200, height: 100 } },
  "DesignSurface.designItems": { value: [{ id: "a", x: 0, y: 0, width: 40, height: 20 }] },
  "DesignSurface.selection": { value: ["a"] },
  "DesignSurface.tool": { value: { kind: "create", token: "Button" } },
  "DesignSurface.dropPreview": { value: { x: 4, y: 6, width: 30, height: 20 } },
  "DockLayout.mode": { value: "run" },
  "DockLayout.defaultLayout": {
    value: {
      version: 1,
      root: { kind: "center" },
      hidden: ["x"],
      lastPosition: {},
      autoHide: { left: [], right: [], top: [], bottom: [] },
      autoHideSize: {},
      floating: [],
    },
  },
  "DocumentLayout.tabs": { value: [{ id: "c", title: "C" }] },
  "DocumentLayout.activeTab": { value: "a" },
  "DocumentLayout.tabPosition": { value: "left" },
  "FileTile.spec": { value: "px-folder" },
  "FileTile.syncing": { value: "up" },
  "IconGrid.value": { value: ["b"] },
  "IconGrid.fileTiles": { value: [{ id: "c", title: "Notes.txt" }] },
  "PropertyGrid.sections": {
    value: [
      { id: "general", label: "General", specs: [{ key: "name", label: "Name", kind: "text" }] },
    ],
  },
  "PropertyGrid.values": { value: { name: "Form1" } },
  "PropertyGrid.defaults": { value: { name: "" } },
  "PropertyGrid.bound": { value: [{ key: "name", formula: "title.value" }] },
  "PropertyGrid.mixed": { value: ["name"] },
  "Segmented.variant": { value: "pill" },
  "Segmented.segmentLabels": { value: ["X", "Y"] },
  "Segmented.segmentIcons": { value: ["file", "folder"] },
  "Segmented.segmentBadges": { value: ["3", ""] },
  "TextArea.completions": { value: ["ada", "grace"] },
  "Segmented.value": { value: "b" },
  "TileGrid.keys": { value: ["a", "b"] },
  "ToolPalette.groups": { value: [{ items: [{ id: "pencil", icon: "edit", label: "Pencil" }] }] },
  "ToolPalette.value": { value: "pencil" },
  "ToolPalette.locked": { value: "pencil" },
  "Tree.nodes": { value: [{ id: "a", label: "A" }] },
  "Tree.expanded": { value: ["a"] },
  "Tree.value": { value: "a" },
  "Tree.values": { value: ["a"] },
  "WindowFramePreview.look": { value: { title: "Form1" } },
  "WindowFramePreview.clientSize": { value: { width: 320, height: 200 } },
  // --- VALUES: Lists, values, pictures and media ---
  "MediaPlayer.volume": { value: 0.4 },
  "MediaControls.player": {
    value: new (await import("./internal/widgets/audio-player.ts")).AudioPlayer(),
  },
  "AssistantCharacter.waveform": { value: [128, 200, 60, 140] },
  "Badge.light": { value: Color.success },
  "Badge.ring": { value: Color.accent },
  "Icon.metrics": { value: { box: 48, icon: 32 } },
  "Icon.spec": { value: "px-mail" },
  "Icon.pictureShadow": { value: Color.danger },
  "ColorPicker.value": { value: Color.danger },
  "ListView.rows": { value: [{ id: "c", label: "Gamma" }] },
  "ListView.value": { value: "b" },
  "Repeater.rowKeys": { value: ["x", "y", "z"] },
  "Repeater.direction": { value: "row" },
  "Repeater.selectedIndex": { value: 1 },
  "Repeater.selectedKey": { value: "b" },
  "Select.entries": { value: [{ value: "c", label: "Gamma" }] },
  "Select.rowKeys": { value: ["x", "y"] },
  "Select.selectedKey": { value: "b" },
  "Select.selectedIndex": { value: 1 },
  "Shape.figure": { value: "ellipse" },
  "Shape.fillColor": { value: Color.accent },
  "Shape.strokeColor": { value: Color.danger },
  "VectorCanvas.scene": { value: { width: 100, height: 80, content: [], overlay: [] } },
  "Slider.marks": { value: [{ value: 50, label: "Half" }] },
  "Slider.valueScale": {
    value: [
      { from: 0, to: 50, share: 1 },
      { from: 50, to: 100, share: 3 },
    ],
  },
};

// --- Helpers ----------------------------------------------------------------

/** `value` as JSON with sorted keys ("undefined" for undefined). */
function stable(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(v).sort()) sorted[key] = (v as Record<string, unknown>)[key];
      return sorted;
    }
    return v;
  });
}

const snapshotOf = (widget: WidgetNode) => stable(widgetKernel(widget).snapshot().state);

/** The state keys two snapshots (`snapshotOf`) disagree on: `area.key` before → after. */
function stateDiff(before: string, after: string): string {
  const a = JSON.parse(before) as Record<string, Record<string, unknown> | undefined>;
  const b = JSON.parse(after) as Record<string, Record<string, unknown> | undefined>;
  const out: string[] = [];
  for (const area of new Set([...Object.keys(a), ...Object.keys(b)]))
    for (const key of new Set([...Object.keys(a[area] ?? {}), ...Object.keys(b[area] ?? {})])) {
      const was = stable(a[area]?.[key]);
      const now = stable(b[area]?.[key]);
      if (was !== now)
        out.push(
          `${area}.${key} ${was === "undefined" ? "unset" : was} → ${now === "undefined" ? "unset" : now}`,
        );
    }
  return out.join("; ") || "the state";
}

/** A representative value different from `current`, from the parameter type. */
function representative(setter: Setter, current: unknown): unknown {
  const given = VALUES[`${setter.owner}.${setter.name}`];
  if (given) return given.value;
  const type = setter.parameterType
    .split("|")
    .map((part) => part.trim())
    .filter((part) => part && part !== "null" && part !== "undefined");
  if (type.length === 1 && type[0] === "boolean") return current !== true;
  if (setter.optional && type.length === 0) return current !== true;
  if (type.length === 1 && type[0] === "number")
    return typeof current === "number" ? current + 3 : 7;
  if (type.every((part) => /^".*"$/.test(part))) {
    const literals = type.map((part) => part.slice(1, -1));
    return literals.find((literal) => literal !== current);
  }
  if (type.length === 1 && type[0] === "string") return current === "sample" ? "other" : "sample";
  return undefined;
}

let modules: Record<string, WidgetClass> | null = null;
async function publicClasses(): Promise<Record<string, WidgetClass>> {
  if (modules) return modules;
  const all: Record<string, WidgetClass> = {};
  for (const file of PUBLIC_MODULES) {
    const module = (await import(file)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(module))
      // Only classes: sdk/gui/react.ts exports function components named
      // like the widgets they render (Button, Text, …).
      if (
        typeof value === "function" &&
        Function.prototype.toString.call(value).startsWith("class") &&
        PUBLIC_WIDGETS.includes(name)
      )
        all[name] = value as WidgetClass;
  }
  return (modules = all);
}

function make(name: string, all: Record<string, WidgetClass>): AnyWidget {
  const factory = FACTORIES[name];
  if (factory) return factory(all) as AnyWidget;
  const Class = all[name];
  if (!Class) throw new Error(`no public class ${name}`);
  return new (Class as unknown as new () => WidgetNode)() as AnyWidget;
}

/** The public classes a setter is checked on. */
function samplesFor(setter: Setter): string[] {
  if (setter.owner === "Widget" || setter.owner === "WidgetNode") {
    const overriding = PUBLIC_WIDGETS.filter((name) =>
      lineage(name).some(
        (info) =>
          info.name !== setter.owner &&
          info.node.members.some(
            (m) =>
              ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === setter.name,
          ),
      ),
    );
    return [...new Set([...WIDGET_SAMPLES, ...overriding])];
  }
  return PUBLIC_WIDGETS.filter((name) => hasAncestor(name, setter.owner));
}

// --- Tests ------------------------------------------------------------------

const candidates = setterCandidates();

describe("setter readers", () => {
  test("every one-value setting setter has a reader or a reasoned exclusion", () => {
    const missing: string[] = [];
    for (const [key, setter] of candidates) {
      if (key in EXCLUDED) continue;
      if (!readerOf(setter.owner, setter.name))
        missing.push(
          `${key}(${setter.optional ? "?" : ""}${setter.parameterType})  ${setter.file}`,
        );
    }
    expect(missing).toEqual([]);
  });

  test("every exclusion names a real setter that has no reader", () => {
    const stale = Object.keys(EXCLUDED).filter((key) => !candidates.has(key));
    expect(stale).toEqual([]);
    const readable = Object.keys(EXCLUDED).filter((key) => {
      const setter = candidates.get(key);
      return setter && readerOf(setter.owner, setter.name);
    });
    expect(readable).toEqual([]);
    for (const [key, entry] of [...Object.entries(EXCLUDED), ...Object.entries(NO_ROUND_TRIP)]) {
      const reason = typeof entry === "string" ? entry : entry.reason;
      expect(`${key}: ${reason.trim()}`).not.toBe(`${key}: `);
    }
    expect(Object.keys(NO_ROUND_TRIP).filter((key) => !candidates.has(key))).toEqual([]);
  });

  test("a setting round-trips through its reader and restores its default", async () => {
    const all = await publicClasses();
    const failures: string[] = [];
    for (const [key, setter] of candidates) {
      if (key in EXCLUDED || !readerOf(setter.owner, setter.name)) continue;
      for (const className of samplesFor(setter)) {
        const waiver = waived(key, className);
        if (waiver === "all") continue;
        const where = `${className}.${setter.name}`;
        try {
          const failure = checkSetter(setter, className, all, waiver === "snapshot");
          if (failure) failures.push(`${where}: ${failure}`);
        } catch (error) {
          failures.push(
            `${where}: threw ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
    expect(failures).toEqual([]);
  });
});

function checkSetter(
  setter: Setter,
  className: string,
  all: Record<string, WidgetClass>,
  snapshotWaived: boolean,
): string | null {
  const readerName = readerOf(setter.owner, setter.name);
  if (!readerName) return "no reader";
  const fresh = make(className, all);
  const set = (value: unknown) =>
    (fresh[setter.name] as (v: unknown) => unknown).call(fresh, value);
  const read = () => (fresh[readerName] as () => unknown).call(fresh);
  const before = snapshotOf(fresh);
  const initial = read();
  // 2. Round trip.
  set(initial);
  if (!snapshotWaived && snapshotOf(fresh) !== before)
    return `${setter.name}(${readerName}()) changed ${stateDiff(before, snapshotOf(fresh))}`;
  if (stable(read()) !== stable(initial)) return `${readerName}() changed after the round trip`;
  // 3. Restore.
  const value = representative(setter, initial);
  if (value === undefined)
    return `needs a representative value in VALUES (${setter.parameterType})`;
  set(value);
  const expected = VALUES[`${setter.owner}.${setter.name}`];
  const reads = expected && "reads" in expected ? expected.reads : value;
  if (stable(read()) !== stable(reads))
    return `${readerName}() read ${stable(read())} after ${setter.name}(${stable(value)})`;
  if (stable(read()) === stable(initial)) return `the representative value is the default`;
  set(initial);
  if (!snapshotWaived && snapshotOf(fresh) !== before)
    return `restoring ${stable(initial)} changed ${stateDiff(before, snapshotOf(fresh))}`;
  if (stable(read()) !== stable(initial)) return `${readerName}() did not read the default back`;
  return null;
}
