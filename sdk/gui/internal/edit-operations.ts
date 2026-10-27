// edit-operations.ts — the standard editing operations (Undo, Redo, Cut,
// Copy, Paste, Select All) as values, and what a text widget needs to offer
// them: a reactive "its session changed" tick the kernel bumps after every
// edit, the keys its own session already answers, and the clipboard I/O a
// command (rather than a key press) has to do itself.
//
// A leaf: no widget, window or renderer imports at run time, so the kernel
// and every text widget can use it.

import { signal, untrack, type Signal } from "../../std/signal.ts";
import type { EditOperation } from "./widgets/widget.ts";
import type { TextEditState } from "./text-editing.ts";
import type { EditingInput } from "../../platform/renderer/editing-contract.ts";
import { chordMatches, parseChord, standardChord, type ChordSample } from "../shortcuts.ts";
import {
  clipboardHostBound,
  prepareCopiedText,
  preparePastedText,
  readClipboardHtml,
  readClipboardText,
  writeClipboardText,
} from "../../platform/clipboard.ts";

/** The standard editing operations, in the order the Edit commands list them. */
export const EDIT_OPERATIONS: readonly EditOperation[] = [
  "undo",
  "redo",
  "cut",
  "copy",
  "paste",
  "select-all",
];

const revisions = new WeakMap<object, Signal<number>>();

/** A reactive read of "`node`'s text session changed": a computed that
 *  calls it runs again after the session's next edit, selection or undo. */
export function watchTextEdits(node: object): void {
  let revision = revisions.get(node);
  if (!revision) revisions.set(node, (revision = signal(0)));
  revision.get();
}

/** Tells the watchers of `node` that its text session changed (the kernel
 *  calls it after each editing request). */
export function textEditsChanged(node: object): void {
  const revision = revisions.get(node);
  if (revision) revision.set(untrack(() => revision.get()) + 1);
}

/** Every chord that runs an editing operation, the platform's own first (it is
 *  the hint). Redo answers both ⇧⌘Z and Ctrl+Y on every platform. */
export function editChords(operation: EditOperation): string[] {
  const own = standardChord(operation);
  if (operation !== "redo") return [own];
  return [own, ...["mod+shift+z", "mod+y"].filter((chord) => chord !== own)];
}

/** Whether a key press is one of the standard editing chords (⌘C, ⌘Z,
 *  ⇧⌘Z…) — the keys a text field or editor answers itself. Shift must match:
 *  ⇧⌘C is no Copy. */
export function isEditingChord(sample: ChordSample): boolean {
  // Sessions take ⇧⌘Z and Ctrl+Y as Redo on every platform.
  const chords = EDIT_OPERATIONS.flatMap((operation) => editChords(operation));
  return chords.some((chord) => {
    const parsed = parseChord(chord);
    return parsed.shift === sample.shift && chordMatches(parsed, sample);
  });
}

const claimants = new WeakSet<object>();

/** Marks `widget` as answering the editing chords itself (a text field, a
 *  code or rich-text editor): while it has the focus, its window's commands
 *  leave those keys to it, and to the window's own key handler after it. */
export function claimEditingKeys(widget: object): void {
  claimants.add(widget);
}

/** Whether `widget` answers the editing chords itself (`claimEditingKeys`). */
export function claimsEditingKeys(widget: object): boolean {
  return claimants.has(widget);
}

/** Whether a command (not a key press) may read and write the clipboard:
 *  a host bound one. Without it Copy, Cut and Paste are not offered. */
export function clipboardAvailable(): boolean {
  return clipboardHostBound();
}

/** Puts text a Copy or Cut command took on the clipboard (a desktop
 *  address goes as its web link, as a copy key does); false when the host
 *  refused it. */
export async function writeEditClipboard(text: string): Promise<boolean> {
  const written = await writeClipboardText(prepareCopiedText(text));
  if (!written) console.warn("[edit-commands] the clipboard refused the copied text");
  return written;
}

/** The text a Paste command inserts, or null when the host would not give
 *  it up (a refused permission, nothing but an image). */
export async function readEditClipboard(): Promise<string | null> {
  const text = await readClipboardText();
  if (text === null) console.warn("[edit-commands] the clipboard gave no text to paste");
  return text === null ? null : preparePastedText(text);
}

/** What a rich Paste command inserts: the clipboard's text and, when the host
 *  can read it, its rich form (`html`, "" when there is none). Null when the
 *  host gave no text. As with the paste key, a text that pasting rewrites (a
 *  web link to a desktop address) drops the rich form, so the rewrite wins. */
export async function readEditClipboardRich(): Promise<{ text: string; html: string } | null> {
  const raw = await readClipboardText();
  if (raw === null) {
    console.warn("[edit-commands] the clipboard gave no text to paste");
    return null;
  }
  const text = preparePastedText(raw);
  const html = text === raw ? ((await readClipboardHtml()) ?? "") : "";
  return { text, html };
}

/** What a text widget with a toolkit editing session offers: Undo and Redo
 *  from its history, Cut and Copy with a selection, Paste and Cut unless it
 *  is read-only, and Select All always. Copy, Cut and Paste also need a
 *  clipboard a command can reach (`clipboardAvailable`). */
export function sessionEditOperations(state: TextEditState, readOnly: boolean): EditOperation[] {
  const clipboard = clipboardAvailable();
  const selected = state.selected !== "";
  const operations: EditOperation[] = [];
  if (!readOnly && state.canUndo) operations.push("undo");
  if (!readOnly && state.canRedo) operations.push("redo");
  if (!readOnly && selected && clipboard) operations.push("cut");
  if (selected && clipboard) operations.push("copy");
  if (!readOnly && clipboard) operations.push("paste");
  operations.push("select-all");
  return operations;
}

/** A text widget's editing session, as the Edit commands drive it. */
export interface TextEditPort {
  /** The session's state now, or null when it is gone (unmounted). */
  state(): TextEditState | null;
  /** Hands the session one input, as the session's own results do. */
  apply(input: EditingInput): void;
}

/** Performs a standard edit on a text session through its own inputs: the
 *  undo and redo commands, a selection, the copied text the session reports,
 *  its `cut`, and pasted `text`. Copy, Cut and Paste reach the clipboard
 *  asynchronously; a Cut removes the text only once the clipboard took it,
 *  and only if the selection is still that text. */
export function performSessionEdit(port: TextEditPort, operation: EditOperation): void {
  const state = untrack(() => port.state());
  if (!state) return;
  switch (operation) {
    case "undo":
    case "redo":
      port.apply({ type: "command", action: { type: operation } });
      return;
    case "select-all":
      port.apply({ type: "select", anchor: 0, focus: state.length });
      return;
    case "copy":
      if (state.selected) void writeEditClipboard(state.selected).catch(reportClipboard);
      return;
    case "cut": {
      const text = state.selected;
      if (!text) return;
      void writeEditClipboard(text)
        .then((written) => {
          if (written && untrack(() => port.state())?.selected === text)
            port.apply({ type: "cut" });
        })
        .catch(reportClipboard);
      return;
    }
    case "paste":
      void readEditClipboard()
        .then((text) => {
          if (text !== null && untrack(() => port.state()))
            port.apply({ type: "text", text, source: "paste" });
        })
        .catch(reportClipboard);
      return;
  }
}

function reportClipboard(error: unknown): void {
  console.error("[edit-commands] the clipboard failed", error);
}
