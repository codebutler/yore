// Shared window names derived from the same generated descriptors and Wren methods as the prelude.
import { completionMembers, inheritedSignatures } from "../bindings/model.ts";
import { Window as WindowDesc } from "../generated/gui/toolkit/Window.ts";

/** Every class the prelude declares: reserved, so no control is named one.
 *  (Each window's base class, `<Name>__Window_`, is reserved by its suffix.) */
export const PRELUDE_CLASS_NAMES: readonly string[] = [
  "WrenchHost_",
  "WrenchWindows_",
  "WrenchChrome_",
  "WrenchDesktop_",
  "WrenchWallpaper_",
  "WrenchLayerColor_",
  "WrenchParts_",
  "WrenchTray_",
  "WrenchBind_",
  "WrenchItems_",
  "WrenchCommand_",
  "WrenchMenu_",
  "WrenchCloseBox_",
  "WrenchUndoHistory_",
  "WrenchProgram_",
  "WrenchTrayIcons_",
  "Windows",
  "UserControl",
];

/** What every designed window's base class adds to the toolkit Window it is: its
 *  run id and document, its place in Wrench's lifecycle (WrenchWindows_: show,
 *  showDialog and load run as the window, a failed one leaves it closed, a
 *  made visual's goes on the desktop), and the window-level members that are
 *  Wrench's until they are toolkit API — its key, the controls and Groups
 *  (the designer's). Load, Unload, isLoaded, close and the dialog's answer
 *  are the toolkit Window's own. */
export const FORM_RUN_MEMBERS = [
  "toString { NAME }",
  // A document's copy (its document kind asked for a window for it): its
  // window is made with the document, it never hides to the tray, and a
  // file's copy in a kind that shares lists YoreLink… in its title palette
  // (a peer's copy of a shared document leaves by closing).
  "document_ { _document }",
  "claimed_ { _claim }",
  "claimed_=(value) { _claim = value }",
  'shared_ { _document != null && WrenchWindows_.shares_ && _document.shareState.role != "peer" }',
  // Its Load ran (and its Unload has not); it was closed (close(), its
  // close box, or a Load that failed): Windows.X is a fresh one then.
  "loaded_ { _loaded == true }",
  "loaded_=(value) { _loaded = value }",
  "closed_ { _closed == true }",
  "closed_=(value) { _closed = value }",
  // A made visual's window on the desktop layer instead of a window.
  "callbackOwner_ { this }",
  "layer_ { _layer }",
  "layer_=(value) { _layer = value }",
  // Which copy this is, as the program names it (a note's path): Windows.find
  // finds it by its key, and Remember Position keeps its place per key.
  "key { _key }",
  "key=(value) {\n    _key = value\n    WrenchWindows_.keyed_(this)\n  }",
  // Whether its window is showing; setting it shows or hides the window.
  "visible { WrenchWindows_.visible_(this) }",
  "visible=(value) { value ? show() : hide() }",
  "load() { WrenchWindows_.load_(this, null) }",
  "load(arg) { WrenchWindows_.load_(this, arg) }",
  "loadNow_(arg) { super.load(arg) }",
  "show() { WrenchWindows_.show_(this) }",
  "showNow_() { super.show() }",
  "showDialog() { WrenchWindows_.showDialog_(this, null) }",
  "showDialog(arg) { WrenchWindows_.showDialog_(this, arg) }",
  "showDialogNow_(arg) { super.showDialog(arg) }",
  "hide() { WrenchWindows_.hide_(this) }",
  "hideNow_() { super.hide() }",
  "close() { WrenchWindows_.close_(this, null) }",
  "close(result) { WrenchWindows_.close_(this, result) }",
  "closeNow_(result) { super.close(result) }",
  "controls { WrenchPlace_.controls_(this, null) }",
  "group(name) { WrenchPlace_.controls_(this, name) }",
  "add(control) { WrenchPlace_.add_(this, control, null, null) }",
  "add(control, container) { WrenchPlace_.add_(this, control, container, null) }",
  "add(control, container, slot) { WrenchPlace_.add_(this, control, container, slot) }",
  "remove(control) { WrenchPlace_.remove_(this, control) }",
  // What its build_() made (control-source.ts) and the box they are on.
  "made_ { _made }",
  "made_=(value) { _made = value }",
  "surface_ { _surface }",
  "surface_=(value) { _surface = value }",
  "repeatItems_ { _repeatItems }",
  "repeatItems_=(value) { _repeatItems = value }",
  // A live formula: `status.text = live { "%(left.value) left" }` (F16 § 2.1).
  // A property given a Computed binds to it (the generated setter rule).
  "live(fn) { Signal.computed(fn) }",
];

/** What every window answers on `this`: Window's members and Object's. A
 *  control named one would hide it (the run class's getter wins). */
export const FORM_MEMBER_NAMES: ReadonlySet<string> = new Set([
  ...completionMembers(inheritedSignatures(WindowDesc)).map((m) => m.name),
  ...FORM_RUN_MEMBERS.map((m) => /^[a-z]\w*/i.exec(m)?.[0] ?? "").filter(
    (n) => n && !n.endsWith("_"),
  ),
  "type",
  "toString",
]);
