// commands.ts — Command, one declared command for every surface: its label,
// glyph, key chords, enabled and checked state and run handler are declared
// once, and the title palette, a menu row and a toolbar button all follow it.

/**
 * One command an app offers: declared once, shown wherever the app wants it.
 *
 * A command has an id, a label, a glyph, key chords, an enabled state, a
 * checked state and a handler. `menuItem()` makes a menu row that follows it
 * and `toolButton()` a toolbar button, so a surface never restates what the
 * command is.
 *
 * @example
 * ```wren
 * import "gui/commands" for Command
 * var go = Command.new("go", "Go").icon("play").shortcut("mod+p")
 * go.onRun {|e| System.print("went") }
 * go.run() //> went
 * ```
 *
 * @example
 * ```ts
 * import { Command } from "../../sdk/gui/commands.ts";
 * const go = new Command("go", "Go").icon("play").shortcut("mod+p");
 * go.onRun(() => console.log("went"));
 * go.run();
 * ```
 *
 * @wren-service
 */

import {
  actionCompletion,
  commandCompletionOwner,
  observeActionFailure,
  withCommandCompletionOwner,
} from "./internal/action-completion.ts";
import type { JsonValue } from "../std/json-value.ts";
import { effect, signal, untrack, type Dispose, type ReadSignal } from "../std/signal.ts";
import { Menu, menuOpening } from "./internal/menu-tree.ts";
import { Button } from "./internal/widgets/button.ts";
import { availableShortcuts, formatShortcut } from "./shortcuts.ts";
import { itemAt } from "../std/array.ts";
import { Listeners } from "./internal/listeners.ts";

/** How a command's toolbar button looks: "tool", a glyph (or its label when
 *  it has none), or "iconLabel", its glyph over its label. */
export type ToolButtonLook = "tool" | "iconLabel";

/** How a command shows that it is on: "check", a check mark (a toggle), or
 *  "radio", a radio dot (one of a set of choices). */
export type CommandIndicator = "check" | "radio";

// A menu row has no release hook, and menus are rebuilt each time they open,
// so the effects that keep a row current must not keep the row alive: they
// reach it through a WeakRef, and a row's effects are disposed once the row
// has been collected. (An effect made under an owner also ends with it.)
const releasedRows = new FinalizationRegistry<Dispose[]>((stops) => {
  for (const stop of stops) stop();
});

/** Runs `sync(row)` now and whenever the signals it reads change, for as long as `row` lives. */
function follow(row: Menu, stops: Dispose[], sync: (row: Menu) => void): void {
  const ref = new WeakRef(row);
  stops.push(
    effect(() => {
      const live = ref.deref();
      if (live) sync(live);
    }),
  );
}

/** How a command's menu row differs from the command itself. */
export interface CommandMenuItemOptions {
  /** The row's text in place of the command's label, for a context menu that names the object it acts on ("Edit Link…", "Insert 2 rows above"). */
  readonly label?: string;
}

/** What a command's run handler is told. */
export interface CommandRunEvent {
  /** The command that ran. */
  readonly command: Command;
}

/** One command an app declares once and shows on any surface. */
export class Command {
  /** The command's stable name ("file.save"). */
  readonly id: string;
  readonly #label = signal("");
  readonly #icon = signal<string | null>(null);
  readonly #group = signal("");
  readonly #tooltip = signal<string | null>(null);
  readonly #chords = signal<readonly string[]>([]);
  readonly #enabled = signal(true);
  readonly #visible = signal(true);
  readonly #checked = signal<boolean | null>(null);
  readonly #indicator = signal<CommandIndicator>("check");
  readonly #submenu = signal<readonly Command[] | Menu | null>(null);
  readonly #handlers = new Listeners<(e: CommandRunEvent) => unknown>();
  #tag: JsonValue = null;
  // The effects that follow a bound signal; binding again replaces them.
  #enabledBinding: Dispose | null = null;
  #visibleBinding: Dispose | null = null;
  #checkedBinding: Dispose | null = null;
  #labelBinding: Dispose | null = null;
  #iconBinding: Dispose | null = null;

  /** Makes a command named `id` that shows `label`. */
  constructor(id: string, label: string = "") {
    this.id = id;
    this.#label.set(label);
  }

  /** Sets the text the command shows ("Save"). */
  label(value: string): this {
    this.#label.set(value);
    return this;
  }

  /** The text the command shows. */
  getLabel(): string {
    return this.#label.get();
  }

  /** `label()` that follows a signal ("Release control" while controlling);
   *  binding again replaces the earlier signal. */
  bindLabel(value: ReadSignal<string>): this {
    this.#labelBinding?.();
    this.#labelBinding = effect(() => this.label(value.get()));
    return this;
  }

  /**
   * Sets the glyph the command shows (an icon name, "save"); null for none.
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * var save = Command.new("save", "Save").icon("save")
   * save.icon = null
   * System.print(save.icon) //> null
   * ```
   */
  icon(name: string | null): this {
    this.#icon.set(name ? name.replace(/^px-/, "") : null);
    return this;
  }

  /** The glyph the command shows, or null. */
  getIcon(): string | null {
    return this.#icon.get();
  }

  /** `icon()` that follows a signal; binding again replaces the earlier signal. */
  bindIcon(value: ReadSignal<string | null>): this {
    this.#iconBinding?.();
    this.#iconBinding = effect(() => this.icon(value.get()));
    return this;
  }

  /** Sets where a palette files the command ("View ▸ Panels"); empty for the top. */
  group(path: string): this {
    this.#group.set(path);
    return this;
  }

  /** Where a palette files the command. */
  getGroup(): string {
    return this.#group.get();
  }

  /** Sets the text a tooltip shows; null shows the label. */
  tooltip(value: string | null): this {
    this.#tooltip.set(value || null);
    return this;
  }

  /** The text a tooltip shows: its own, or the label. */
  getTooltip(): string {
    return this.#tooltip.get() ?? this.#label.get();
  }

  /**
   * Sets the keys that run the command ("mod+p", "f5"); null for none. Every
   * chord runs it, and a hint shows the first.
   *
   * A chord is modifiers and one key joined by `+`, in TypeScript and Wren
   * alike: `mod` (Ctrl, or ⌘ on a Mac), `ctrl` (the Control key itself, on
   * a Mac too), `meta`, `alt`, `shift`, then the key as `KeyboardEvent.key`
   * names it, lowercase (`s`, `f5`, `arrowup`, `delete`, `space`). It is
   * not a hint: "Ctrl+S" would be the Control key on a Mac, never ⌘; write
   * "mod+s". Hints show a chord the platform's way (Ctrl+S, or ⌘S on a
   * Mac).
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * var save = Command.new("save", "Save").shortcut("mod+s", "f2")
   * System.print(save.getShortcuts().count) //> 2
   * ```
   */
  shortcut(chord: string | null, ...more: string[]): this {
    this.#chords.set(chord === null ? [] : [chord, ...more].filter((c) => c.trim() !== ""));
    return this;
  }

  /** The first chord that runs the command, or null. */
  getShortcut(): string | null {
    return this.getShortcuts()[0] ?? null;
  }

  /** Every chord that runs the command. */
  getShortcuts(): string[] {
    return this.#chords.get().slice();
  }

  /** The first chord as display text ("Ctrl+P", "⌘P" on a Mac), or null. */
  shortcutHint(): string | null {
    const chord = itemAt(availableShortcuts(this.#chords.get()), 0) ?? null;
    return chord === null ? null : formatShortcut(chord);
  }

  /** Lets the command run, or greys it out. */
  enabled(value: boolean): this {
    this.#enabled.set(value);
    return this;
  }

  /** Whether the command can run. */
  isEnabled(): boolean {
    return this.#enabled.get();
  }

  /** `enabled()` that follows a signal; binding again replaces the earlier signal. */
  bindEnabled(value: ReadSignal<boolean>): this {
    this.#enabledBinding?.();
    this.#enabledBinding = effect(() => this.enabled(value.get()));
    return this;
  }

  /**
   * Offers the command, or leaves it out where it does not apply: a hidden
   * command is in no palette, menu or toolbar, and its keys and `run` do
   * nothing (a disabled one is shown greyed).
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * var delete = Command.new("delete", "Delete").visible(false)
   * delete.onRun {|e| System.print("deleted") }
   * System.print(delete.run()) //> false
   * ```
   */
  visible(value: boolean): this {
    this.#visible.set(value);
    return this;
  }

  /** Whether the command is offered. */
  isVisible(): boolean {
    return this.#visible.get();
  }

  /** `visible()` that follows a signal; binding again replaces the earlier signal. */
  bindVisible(value: ReadSignal<boolean>): this {
    this.#visibleBinding?.();
    this.#visibleBinding = effect(() => this.visible(value.get()));
    return this;
  }

  /** Marks the command on or off, as a toggle; null makes it no toggle. */
  checked(value: boolean | null): this {
    this.#checked.set(value);
    return this;
  }

  /** Whether the command is on; null when it is no toggle. */
  isChecked(): boolean | null {
    return this.#checked.get();
  }

  /** `checked()` that follows a signal; binding again replaces the earlier signal. */
  bindChecked(value: ReadSignal<boolean | null>): this {
    this.#checkedBinding?.();
    this.#checkedBinding = effect(() => this.checked(value.get()));
    return this;
  }

  /**
   * Shows the checked state as a check mark ("check", the default: a
   * toggle) or as a radio dot ("radio": one of a set of choices, as a
   * level or a mode), in a menu row and in the title palette.
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * var strict = Command.new("strict", "Strict").indicator("radio").checked(true)
   * System.print(strict.indicator) //> radio
   * ```
   */
  indicator(value: CommandIndicator): this {
    this.#indicator.set(value);
    return this;
  }

  /** How the command shows its checked state: "check" or "radio". */
  getIndicator(): CommandIndicator {
    return this.#indicator.get();
  }

  /**
   * Gives the command a submenu: child commands (a fixed list), or a `Menu`
   * that fills itself as it opens (Recents); null for none.
   */
  submenu(children: readonly Command[] | Menu | null): this {
    this.#submenu.set(children);
    return this;
  }

  /** The `Menu` submenu, if one was set; null when there is none or child commands were set. */
  getSubmenu(): Menu | null {
    const submenu = this.#submenu.get();
    return submenu instanceof Menu ? submenu : null;
  }

  /** The child commands of the submenu, if they were set (empty otherwise). */
  getChildren(): Command[] {
    const submenu = this.#submenu.get();
    return submenu instanceof Menu || submenu === null ? [] : submenu.slice();
  }

  /**
   * Keeps a value of your own with the command (the toolkit never reads it),
   * so one handler shared by several commands can tell which ran.
   *
   * @example
   * ```wren
   * import "gui/commands" for Command
   * var open = Command.new("open", "Open").tag("a.txt")
   * open.onRun {|e| System.print(e.command.tag) }
   * open.run() //> a.txt
   * ```
   */
  tag(value: JsonValue): this {
    this.#tag = value;
    return this;
  }

  /** The value kept with `tag`, or null. */
  getTag(): JsonValue {
    return this.#tag;
  }

  /** The command was run: the handler runs. */
  onRun(handler: (e: CommandRunEvent) => unknown): this {
    this.#handlers.add(handler);
    return this;
  }

  /** Runs the command; false when it is disabled, hidden or nothing handles it. */
  run(): boolean {
    return untrack(() => {
      if (!this.#enabled.get() || !this.#visible.get() || this.#handlers.size === 0) return false;
      const event: CommandRunEvent = { command: this };
      const owner = commandCompletionOwner(this);
      const admitted = new Set<Promise<unknown>>();
      for (const handler of this.#handlers.values()) {
        const result: unknown = handler(event);
        if (result instanceof Promise) {
          const operation: Promise<unknown> = result;
          if (admitted.has(operation)) continue;
          admitted.add(operation);
          // A command ignores incidental fulfilled values; its owner tracks
          // completion only. Rejection propagates the exact original reason.
          const completion = operation.then(() => {});
          if (owner) owner.own(completion);
          else observeActionFailure(completion, "[command] action rejected:");
        }
      }
      return true;
    });
  }

  #runForSurface(): Promise<void> | undefined {
    const pending = new Set<Promise<void>>();
    try {
      withCommandCompletionOwner(
        this,
        {
          own: (completion) => {
            pending.add(completion);
          },
        },
        () => this.run(),
      );
    } catch (error) {
      // Earlier handlers are already running even when a later handler throws.
      for (const completion of pending)
        observeActionFailure(completion, "[command] action rejected:");
      throw error;
    }
    return actionCompletion(pending);
  }

  /**
   * A menu row that follows the command (its label, glyph, hint, enabled and
   * checked state) and runs it. Child commands become the row's submenu; a
   * `Menu` submenu is filled each time the row opens. `options.label` words
   * the row for what it acts on and stays while the rest follows the command.
   *
   * @example
   * ```ts
   * import { Command } from "../../sdk/gui/commands.ts";
   * const link = new Command("page.link", "Insert Link…");
   * const row = link.menuItem({ label: "Edit Link…" });
   * console.log(row.getText()); // "Edit Link…"
   * ```
   */
  menuItem(options: CommandMenuItemOptions = {}): Menu {
    const fixedLabel = options.label;
    const item = new Menu(fixedLabel ?? this.getLabel());
    const stops: Dispose[] = [];
    releasedRows.register(item, stops);
    item.onClick(() => this.#runForSurface());
    follow(item, stops, (row) => {
      row.text(fixedLabel ?? this.#label.get());
      row.icon(this.#icon.get());
      row.shortcutHint(this.shortcutHint());
      row.enabled(this.#enabled.get());
      row.visible(this.#visible.get());
      // A radio row draws its dot on or off; a check row (no indicator) a
      // check mark only while it is on.
      row.indicator(this.#indicator.get() === "radio" ? "radio" : null);
      row.checked(this.#checked.get() === true);
    });
    const submenu = untrack(() => this.#submenu.get());
    if (submenu instanceof Menu) {
      // A Menu's items sit in one parent: borrow them while the row is open
      // and give them back before the next fill.
      const ref = new WeakRef(item);
      item.onOpen(() => {
        const row = ref.deref();
        const open = this.#submenu.get();
        if (!row || !(open instanceof Menu)) return;
        const borrowed = row.items();
        if (borrowed.length) open.replaceItems(borrowed);
        menuOpening(open);
        row.replaceItems(open.items());
      });
    } else if (submenu) {
      follow(item, stops, (row) => {
        const kids = this.#submenu.get();
        row.replaceItems(
          Array.isArray(kids) ? (kids as readonly Command[]).map((c) => c.menuItem()) : [],
        );
      });
    }
    return item;
  }

  /**
   * A toolbar button that follows the command: in the "tool" look (the
   * default) its glyph, or its label as text when it has none; in the
   * "iconLabel" look its glyph over its label. Its tooltip reads
   * "Label (hint)"; it is pressed while checked and disabled while the
   * command is, and a command with a submenu opens it (a text button of one
   * draws the labeled-picker caret after its label, `Button.dropdown()`, an
   * icon button the corner caret). Pressing it leaves
   * the focus where it was, so the command acts on the focused editor.
   */
  toolButton(look: ToolButtonLook = "tool"): Button {
    const button = new Button().look(look).focusOnPress(false);
    const submenu = untrack(() => this.#submenu.get());
    let picker = false;
    button.own(
      effect(() => {
        const icon = this.#icon.get();
        const label = this.#label.get();
        // A text button that opens a menu is a labeled picker: the caret
        // follows its label. An icon button keeps the corner caret.
        if (submenu && !icon !== picker) {
          picker = !icon;
          button.dropdown(picker);
        }
        if (look === "iconLabel") {
          button.iconName(icon ?? "").text(label);
          // An iconLabel caption is also its tooltip: put the command's back.
          button.tooltip(this.getTooltip());
        } else if (icon) button.text("").icon(icon);
        else button.iconName("").text(label);
        button.ariaLabel(label);
      }),
    );
    button.own(
      effect(() => {
        button.shortcut(this.shortcutHint());
        button.tooltip(this.getTooltip());
      }),
    );
    button.own(effect(() => void button.pressed(this.#checked.get() === true)));
    button.own(effect(() => void button.enabled(this.#enabled.get())));
    button.own(effect(() => void button.hidden(!this.#visible.get())));
    if (submenu instanceof Menu) button.menu(submenu);
    else if (submenu) button.menu(new Menu().replaceItems(submenu.map((c) => c.menuItem())));
    else button.onClick(() => this.#runForSurface());
    return button;
  }
}
