// IconGrid label widget (#950).

import { Input } from "./input.ts";
import { Widget, accentColor, INHERIT_PAINT, transparentColor, windowColor } from "./widget.ts";
import { widgetKernel } from "../widget-kernel-access.ts";

type RenameCommit = (name: string) => void | Promise<void>;
/** How a name is edited. */
export interface RenameOptions {
  /** The field's width; the label's own by default. */
  readonly width?: number;
  /** It names a folder: a dot in it begins no extension. */
  readonly folder?: boolean;
}
let renameAt: (
  label: IconGridLabel,
  options?: RenameOptions,
  commit?: RenameCommit,
) => Promise<string | null>;

/** Where a file's name ends and its extension begins ("Notes.tar.gz": after
 *  "Notes"): what a rename selects, so that typing a new name keeps what the
 *  file is. A name that is all extension (".profile") is all name. */
export function nameEnd(name: string): number {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1 || /\s/.test(name.slice(dot))) return name.length;
  const inner = name.lastIndexOf(".", dot - 1);
  return inner > 0 && name.slice(inner, dot).toLowerCase() === ".tar" ? inner : dot;
}

/** Internal shared file UI: retain the name until its storage commit settles. */
export function commitIconGridLabelRename(
  label: IconGridLabel,
  commit: RenameCommit,
  options?: RenameOptions,
): Promise<string | null> {
  return renameAt(label, options, commit);
}

/** Internal (the shared desktop): `beginRename` with the field `width` wide
 *  rather than the label's laid-out or maximum width. */
export function beginIconGridLabelRenameAt(
  label: IconGridLabel,
  width: number,
): Promise<string | null> {
  return renameAt(label, { width });
}

/**
 * The name under an icon tile, editable in place: an icon grid's tiles, the
 * desktop's icons and the file manager's list and column rows. Internal —
 * programs get it inside `IconGrid.iconTile` and `IconGrid.fileTile`.
 */
export class IconGridLabel extends Widget {
  #renamePending = false;
  static {
    renameAt = (label, options, commit) =>
      new Promise((resolve) => {
        label.#rename(resolve, options, commit);
      });
  }

  /** A label showing `text`. */
  constructor(text = "") {
    super("box");
    if (text) this.text(text);
  }

  /**
   * Edits the name in place: the label becomes a field until Enter, Escape
   * or a click elsewhere. Resolves with the new name, or null when the edit
   * was cancelled or left the name as it was (the label shows the new name
   * either way; refusing it is the caller's, by setting the text back).
   */
  beginRename(): Promise<string | null> {
    return new Promise((resolve) => {
      this.#rename(resolve);
    });
  }

  #rename(
    done: (name: string | null) => void,
    { width: editWidth, folder = false }: RenameOptions = {},
    commitName?: RenameCommit,
  ): void {
    const parent = this.parent;
    if (!parent || this.lifecycle === "disposed" || this.#renamePending) {
      done(null);
      return;
    }
    const index = parent.childNodes.indexOf(this);
    if (index < 0) {
      done(null);
      return;
    }
    const original = this.state.content.text ?? "";
    const input = widgetKernel(new Input({ bare: true }).value(original).font("inherit"))
      .paint({ foreground: INHERIT_PAINT })
      .background(windowColor())
      .border(transparentColor(), 0)
      .outline(accentColor(), 1, 0)
      .padding(0)
      .margin(0)
      .block()
      .boxBorder()
      .textAlign("center");
    try {
      const rect = this.measure();
      const maxWidth = this.state.layout.maxWidth;
      const width = editWidth ?? (maxWidth?.unit === "px" ? maxWidth.value : rect.width);
      input
        .w(width)
        .maxW(width)
        .h(rect.height)
        .lineHeight(`${String(rect.height)}px`);
    } catch {
      // Detached / recording renderers may not provide measurements.
    }
    parent.remove(this);
    parent.insert(input, index);

    let finished = false;
    // The label is detached while its editor is mounted. Retiring that editor
    // must also retire the label, without committing or resurrecting its parent.
    input.own(() => {
      if (finished) return;
      finished = true;
      this.dispose();
      done(null);
    });
    const finish = (commit: boolean) => {
      if (finished) return;
      finished = true;
      const next = input.getValue().trim();
      parent.remove(input);
      input.dispose();
      this.text(commit && next ? next : original);
      parent.insert(this, index);
      if (!commit || !next || next === original) {
        done(null);
        return;
      }
      if (!commitName) {
        done(next);
        return;
      }
      this.#renamePending = true;
      const failed = (error: unknown) => {
        this.#renamePending = false;
        if (this.lifecycle !== "disposed" && this.state.content.text === next) this.text(original);
        console.error("[icon-grid-label] rename commit:", error);
        done(null);
      };
      try {
        void Promise.resolve(commitName(next)).then(() => {
          this.#renamePending = false;
          done(next);
        }, failed);
      } catch (error) {
        failed(error);
      }
    };
    input
      .onEnter(() => {
        finish(true);
      })
      .onEscape(() => {
        finish(false);
      })
      .onBlurValue(() => {
        finish(true);
      });
    input.focus().setTextSelection({ start: 0, end: folder ? original.length : nameEnd(original) });
  }
}
