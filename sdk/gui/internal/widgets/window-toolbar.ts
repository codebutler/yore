// window-toolbar.ts — the window's toolbar slot: frame chrome between the
// titlebar and the content that draws the window's toolbar arrangement. The
// Window decides when it is in the frame (#toolbar in window.ts); this draws
// what the arrangement says.
//
// Each change of arrangement or labels style lays a fresh Toolbar out (its
// overflow state starts over), but the buttons are kept: one per command
// for as long as the command stays on the toolbar, so a button's hover and
// pressed state survive a command being added elsewhere, and an item's
// content is the app's own widget, moved and never disposed here.

import { effect, root, untrack, type Dispose } from "../../../std/signal.ts";
import { detachedRoot } from "../../../std/internal/reactive.ts";
import { Command } from "../../commands.ts";
import type { ToolbarEntry, ToolbarItem, ToolbarLabels } from "../../toolbar-item.ts";
import { firstTabStop } from "../../widget-kernel.ts";
import { Box } from "./box.ts";
import type { Button } from "./button.ts";
import { Spacer } from "./spacer.ts";
import { Toolbar } from "./toolbar.ts";
import { ToolbarSeparator } from "./toolbar-separator.ts";
import { ToolbarSpace } from "./toolbar-space.ts";
import type { Widget } from "./widget.ts";

/** What the slot draws from: reactive reads the Window answers. */
export interface WindowToolbarSource {
  /** The resolved arrangement: only ids the window knows. */
  entries(): readonly ToolbarEntry[];
  labels(): ToolbarLabels;
  command(id: string): Command | null;
  item(id: string): ToolbarItem | null;
  /** Keep an app item mounted when it leaves the visible arrangement. */
  retain?(content: Widget): void;
  /** A right-click on the strip, at a point on the page: the window system
   *  opens the toolbar's menu there. */
  menu?(x: number, y: number): void;
}

/** How a slot is drawn. */
export interface WindowToolbarOptions {
  /** A picture of the strip: nothing in it takes the pointer or the focus,
   *  and it has no right-click menu. A designer's preview draws its form's
   *  toolbar this way, with the same builder a real window uses. */
  readonly inert?: boolean;
}

/** The toolbar slot of a window frame. */
export class WindowToolbar extends Box {
  readonly #source: WindowToolbarSource;
  #bar: Toolbar | null = null;
  /** The button made for each command on the toolbar, in the labels style
   *  it was made for. */
  #buttons = new Map<Command, Button>();
  #buttonLabels: ToolbarLabels | null = null;
  /** What the shown toolbar was built from: rebuilt only when it changes. */
  #built: readonly unknown[] = [];
  /** The items' content widgets the shown toolbar holds. */
  #contents = new Set<Widget>();

  constructor(source: WindowToolbarSource, options: WindowToolbarOptions = {}) {
    super();
    this.#source = source;
    this.flow("column").flexNone().minW(0);
    if (options.inert) this.inert();
    if (source.menu && !options.inert) {
      this.onRightClick((sample) => {
        source.menu?.(sample.x, sample.y);
        return { type: "consume" };
      });
    }
    // The slot outlives any view that declared the toolbar: its effect is
    // its own, ended when the slot is disposed.
    const stop = root((dispose: Dispose) => {
      effect(() => {
        this.#render();
      });
      return dispose;
    });
    this.own(stop);
    this.own(() => {
      for (const button of this.#buttons.values()) button.dispose();
      this.#buttons.clear();
    });
  }

  /** The Toolbar it shows now (null before anything is drawn). */
  bar(): Toolbar | null {
    return this.#bar;
  }

  /** Gives the focus to the first thing on the strip that can have it; false
   *  when nothing can. */
  focusFirst(): boolean {
    const stop = this.lifecycle === "mounted" ? firstTabStop(this) : null;
    stop?.focus();
    return stop !== null;
  }

  #render(): void {
    const labels = this.#source.labels();
    const parts = tidySeparators(this.#source.entries().map((entry) => this.#part(entry)));
    untrack(() => {
      this.#show(labels, parts);
    });
  }

  /** What one entry is: a separator or space, a command, or an item's
   *  content (read reactively, so a later content shows). */
  #part(entry: ToolbarEntry): ToolbarEntry | Command | Widget | null {
    if (entry === "separator" || entry === "space" || entry === "flexible-space") return entry;
    const command = this.#source.command(entry);
    if (command) return command;
    return this.#source.item(entry)?.getContent() ?? null;
  }

  #show(labels: ToolbarLabels, parts: readonly (ToolbarEntry | Command | Widget | null)[]): void {
    const built = [labels, ...parts];
    if (built.length === this.#built.length && built.every((part, i) => part === this.#built[i]))
      return;
    this.#built = built;
    if (labels !== this.#buttonLabels) {
      for (const button of this.#buttons.values()) button.dispose();
      this.#buttons.clear();
      this.#buttonLabels = labels;
    }
    const keep = new Set<Command>();
    const children: Widget[] = [];
    for (const part of parts) {
      if (part === null) continue;
      if (part === "separator") children.push(new ToolbarSeparator());
      else if (part === "flexible-space") children.push(new Spacer());
      else if (part === "space") children.push(new ToolbarSpace());
      else if (typeof part === "string") continue;
      else if (part instanceof Command) {
        keep.add(part);
        let button = this.#buttons.get(part);
        if (!button) {
          // The button's own effects belong to it, not to this render.
          button = detachedRoot(() =>
            part.toolButton(labels === "icons-and-text" ? "iconLabel" : "tool"),
          );
          this.#buttons.set(part, button);
        }
        children.push(button);
      } else children.push(part);
    }
    for (const [command, button] of this.#buttons) {
      if (keep.has(command)) continue;
      button.dispose();
      this.#buttons.delete(command);
    }
    const bar = new Toolbar().minW(0);
    for (const child of children) bar.append(child);
    const old = this.#bar;
    const placed = this.#contents;
    this.#bar = bar;
    this.#contents = new Set(children.filter((child) => !this.#isOwnPart(child)));
    this.append(bar);
    if (old) {
      // What the new bar shows has moved there. An item's content that left
      // the toolbar is the app's, so it is taken out before the old bar (with
      // its separators, spaces and overflow button) is disposed.
      this.remove(old);
      for (const content of placed) {
        if (!old.contains(content)) continue;
        if (this.#source.retain) this.#source.retain(content);
        else content.parent?.remove(content);
      }
      old.dispose();
    }
  }

  /** Whether a toolbar child is the slot's own: a separator, a space or a
   *  command's button (not an app's item content). */
  #isOwnPart(child: Widget): boolean {
    // (A ToolbarSpace is a ToolbarSeparator.)
    if (child instanceof ToolbarSeparator || child instanceof Spacer) return true;
    for (const button of this.#buttons.values()) if (button === child) return true;
    return false;
  }
}

type Part = ToolbarEntry | Command | Widget | null;

/** The parts less what shows nothing (an item with no content) and less the
 *  separators that would separate nothing: at either end, or after another
 *  separator, as dropped ids can leave them. Spaces are kept where they are. */
function tidySeparators(parts: readonly Part[]): Part[] {
  const shown = parts.filter((part) => part !== null);
  const isContent = (part: Part) =>
    part !== "separator" && part !== "space" && part !== "flexible-space";
  const out: Part[] = [];
  let contentSinceKept = false;
  shown.forEach((part, i) => {
    if (part !== "separator") {
      if (isContent(part)) contentSinceKept = true;
      out.push(part);
      return;
    }
    let contentAhead = false;
    for (const next of shown.slice(i + 1)) {
      if (next === "separator") break;
      if (isContent(next)) {
        contentAhead = true;
        break;
      }
    }
    if (!contentSinceKept || !contentAhead) return;
    out.push(part);
    contentSinceKept = false;
  });
  return out;
}
