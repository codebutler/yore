// The Command Palette (#950 retained widgets): every window's commands in one
// searchable list, opened from the window's title and ⌘/Ctrl+Shift+P
// (`Window.openCommandPalette`). It is built from the quick-open palette's
// pieces (quick-open.ts) and shows the lists palette-model.ts lays out:
//
// - with nothing typed, the window's curated list;
// - a command group's page, a submenu or a command's Menu submenu as a list
//   pushed on top, opening with a back row (the list's title) and a rule;
//   → or Enter opens one, ← or Backspace on an empty field goes back (a
//   no-op at the root), Escape closes. A pushed list slides in from the
//   right, the one under it from the left, and the palette's height eases
//   to the new list's;
// - typing searches every command at the root, and only the list on top once
//   one is pushed; a query that starts with a search's prefix searches that
//   search's items instead (`Window.addPaletteSearch`). A search whose prefix
//   is empty takes every plain query (Wrench's symbols, VS Code's files):
//   the commands are then typed after `>`, which an open on the commands
//   puts in the field.
//
// Picking a command closes the palette, gives the focus back to the widget
// that had it, and only then runs the command, so an edit command acts on the
// editor it came from. A disabled row is listed dimmed and does nothing.
//
// It is ordinary toolkit widgets (Popover, Input, ListView, Text, Icon) in the
// menu band, so every renderer draws it the same way.

import { observeActionFailure, withCommandCompletionOwner } from "../action-completion.ts";
import type { UiEnvironment } from "../../../platform/ui-environment.ts";
import { fuzzyFilter } from "../../../std/fuzzy.ts";
import { requiredItem } from "../../../std/array.ts";
import { computed, effect, root, signal, untrack, type ReadSignal } from "../../../std/signal.ts";
import type { Command } from "../../commands.ts";
import { captureFocus, restoreFocus } from "../focus-restore.ts";
import type { MenuItem } from "../menu-engine.ts";
import { sourceRows } from "../menu-tree.ts";
import {
  curatedList,
  groupList,
  menuSubmenuList,
  rowOpens,
  searchRows,
  submenuList,
  type PaletteList,
  type PaletteRow,
  type PaletteWindow,
} from "../palette-model.ts";
import { paletteSearchNeeded, paletteSearchPicked, type PaletteSearch } from "../palette-search.ts";
import { Box } from "./box.ts";
import type { Input } from "./input.ts";
import type { ListView, ListViewItem } from "./list-view.ts";
import type { ListViewRow } from "./list-view-row.ts";
import { Popover } from "./popover.ts";
import {
  QUICK_OPEN_LABEL_INSET,
  QUICK_OPEN_MAX_ROWS,
  fillQuickOpenRow,
  quickOpenFrame,
  quickOpenInput,
  quickOpenList,
  quickOpenListItem,
  type QuickOpenItem,
} from "./quick-open.ts";
import { Text } from "./text.ts";
import { Icon } from "./icon.ts";
import { Style } from "../style.ts";
import { accentColor, foregroundColor, px, type Widget } from "./widget.ts";
import { itemAt } from "../../../std/array.ts";

/** Where a palette hangs: centred on `center`, its top at `top`. */
export interface CommandPalettePlacement {
  /** The horizontal centre, in screen pixels. */
  readonly center: number;
  /** The palette's top edge, in screen pixels. */
  readonly top: number;
}

/** What a Command Palette lists and where it hangs. */
export interface CommandPaletteOptions {
  /** The window whose commands it lists. */
  readonly window: PaletteWindow;
  /** Where it hangs. */
  readonly at: CommandPalettePlacement;
  /** The searches a typed prefix reaches. */
  readonly searches?: readonly PaletteSearch[];
  /** The field's text on open. */
  readonly query?: string;
  /** Its width in pixels (520 by default). */
  readonly width?: number;
  /** The widget whose press toggles it (a window's title): a press there is
   *  not outside, so that widget's own press handler closes it. */
  readonly trigger?: Widget;
}

/** One row as the palette shows it now. */
export interface PaletteEntry extends QuickOpenItem {
  /** What the row is: a list row's kind, or "search" for a search's item. */
  readonly kind: PaletteRow["kind"] | "search";
  /** Whether the keys are on it (Enter picks it). */
  readonly chosen: boolean;
}

/** What a row does when picked, and how it shows. */
interface Shown {
  readonly entry: Omit<PaletteEntry, "chosen" | "id">;
  readonly marks: readonly number[];
  /** Null: it cannot be picked (a header, a rule, a disabled row). */
  readonly pick: (() => void) | null;
}

const PLACEHOLDER = "Search commands";
/** What a query starts with to reach the commands when a search takes the
 *  plain query. */
const COMMANDS_PREFIX = ">";
const EMPTY = "No matching commands";
const FLAT = { checked: false, disabled: false, opens: false } as const;
/** How far a list slides in when one is pushed or popped, and for how long;
 *  the palette's height follows the new list over the same time. */
const SLIDE_PX = 32;
const SLIDE_MS = 140;

let makePalette: (options: CommandPaletteOptions, environment: UiEnvironment) => CommandPalette;

/**
 * A Command Palette: a stack of lists under a query field. Open one with
 * `openCommandPalette` (a Window opens its own with `openCommandPalette()`).
 */
export class CommandPalette extends Popover {
  static {
    makePalette = (options, environment) => new CommandPalette(options).#open(environment);
  }

  readonly #options: CommandPaletteOptions;
  readonly #searches: readonly PaletteSearch[];
  // The search a plain query reaches (its prefix is empty), if any.
  readonly #plain: PaletteSearch | undefined;
  readonly #stack = signal<readonly PaletteList[]>([]);
  readonly #query = signal("");
  readonly #chosen = signal<number | null>(null);
  #shown!: ReadSignal<readonly Shown[]>;
  #input!: Input;
  #list!: ListView<string>;
  #constructionList(): ListView<string> | undefined {
    return this.#list;
  }
  // The list's clipping box: its height eases to a pushed or popped list's.
  #listBox!: Box;
  #cancelHeight: (() => void) | null = null;
  // The palette's reactive scope: its computeds and effects read the
  // window's long-lived command signals, so they end when it closes (not
  // after its fade), never with whoever opened it.
  #endScope: () => void = () => {};
  // Closed: nothing is picked any more, whatever still holds the palette.
  #closed = false;
  // Bumped by every push and pop, so a Menu submenu still loading when
  // the user moved on is not pushed.
  #request = 0;

  private constructor(options: CommandPaletteOptions) {
    const width = options.width ?? 520;
    const content = new Box();
    super({
      anchor: {
        left: options.at.center - width / 2,
        right: options.at.center + width / 2,
        top: options.at.top,
        bottom: options.at.top,
      },
      content,
      placement: "bottom-start",
      band: "menu",
      ...(options.trigger ? { trigger: options.trigger } : {}),
    });
    this.#options = options;
    this.#searches = options.searches ?? [];
    this.#plain = this.#searches.find((search) => search.getPrefix() === "");
    // With no query the palette opens on the commands.
    const query = options.query ?? this.#rootText();
    root((dispose) => {
      this.#endScope = dispose;
      this.#shown = computed(() => this.#compute());
      this.#stack.set([curatedList(options.window)]);
      this.#query.set(query);
      this.#chooseFirst();

      this.#input = quickOpenInput(PLACEHOLDER)
        .value(query)
        .onInput((value) => {
          this.#query.set(value);
          this.#chooseFirst();
        });
      // The field's hint names the search its prefix is in.
      this.own(
        effect(() => {
          const hint = this.#activeSearch()?.getPlaceholder() ?? PLACEHOLDER;
          this.#input.placeholder(hint).ariaLabel(hint);
        }),
      );
      const rows = computed((): readonly ListViewItem<string>[] =>
        this.#shown
          .get()
          .map(({ entry, marks }, index) =>
            quickOpenListItem(index, { ...entry, id: `${entry.kind}:${String(index)}` }, marks),
          ),
      );
      this.#list = quickOpenList((index, row) => {
        this.#fill(index, row);
      });
      this.#list
        .bindRows(rows)
        .bindValue(computed(() => rows.get()[this.#chosen.get() ?? -1]?.id ?? null))
        .onChange((key) => {
          const index = this.#list.indexOfKey(key);
          if (this.#shown.get()[index]?.pick) {
            this.#chosen.set(index);
            this.pick(index);
          } else {
            // A header or a rule is no choice: the keys stay where they were.
            this.#list.value(rows.get()[this.#chosen.get() ?? -1]?.id ?? null);
          }
        })
        .bindEmpty(computed(() => this.#activeSearch()?.getEmpty() ?? EMPTY));
      // A search coming into use is asked for its items.
      let using: PaletteSearch | undefined;
      this.own(
        effect(() => {
          const search = this.#activeSearch();
          if (search && search !== using)
            untrack(() => {
              paletteSearchNeeded(search);
            });
          using = search;
        }),
      );
      this.#listBox = new Box().flexCol().clip().child(this.#list);
      content.child(quickOpenFrame(width, "Command Palette", this.#input, this.#listBox));
    });
    this.own(() => {
      this.#endScope();
    });
  }

  /** How many lists are stacked (1: the root). */
  depth(): number {
    return this.#stack.get().length;
  }

  /** The rows shown now. */
  entries(): readonly PaletteEntry[] {
    const chosen = this.#chosen.get();
    return this.#shown
      .get()
      .map((shown, index) => ({ ...shown.entry, id: String(index), chosen: index === chosen }));
  }

  /** Puts a list on top of the stack and clears the field. */
  push(list: PaletteList): this {
    if (this.#closed) return this;
    this.#request++;
    this.#resize(() => {
      this.#stack.set([...this.#stack.get(), list]);
      this.type(this.#rootText());
    });
    this.#slide(1);
    return this;
  }

  /** Takes the top list off and clears the field; at the root it does nothing. */
  back(): this {
    const stack = this.#stack.get();
    if (stack.length <= 1) return this;
    this.#request++;
    this.#resize(() => {
      this.#stack.set(stack.slice(0, -1));
      this.type(this.#rootText());
    });
    this.#slide(-1);
    return this;
  }

  /** Sets the field's text, as if it was typed. */
  type(text: string): this {
    if (this.#input.getValue() !== text) this.#input.value(text);
    this.#query.set(text);
    this.#chooseFirst();
    return this;
  }

  /** Picks the row at `index`, as a click on it would. */
  pick(index: number): this {
    if (this.#closed) return this;
    this.#shown.get()[index]?.pick?.();
    return this;
  }

  /** Slides the list in from the side it comes from: a pushed list from the
   *  right (`1`), the one under it from the left (`-1`). The frame clips it. */
  #slide(from: 1 | -1): void {
    if (this.#list.lifecycle !== "mounted") return;
    // Rest first: a second slide inside one frame would otherwise take the
    // last one's opening pose (faded, aside) for where it rests.
    this.#list
      .opacity(1)
      .translate(0, 0)
      .enter({ translateX: px(from * SLIDE_PX), opacity: 0 }, SLIDE_MS);
  }

  /** Changes the list (`change`) with the palette's height easing from the
   *  old list's to the new one's, rather than jumping. */
  #resize(change: () => void): void {
    const box = this.#listBox;
    const environment = this.environment;
    this.#cancelHeight?.();
    this.#cancelHeight = null;
    if (
      box.lifecycle !== "mounted" ||
      !environment ||
      environment.services.preferences.read().reducedMotion
    ) {
      change();
      return;
    }
    // Both heights are laid out ones: the box hugs the list, which is
    // capped and scrolls.
    box.motion([], 0).h("auto");
    const from = box.measure().height;
    change();
    box.flush();
    const to = box.measure().height;
    if (Math.abs(to - from) < 1) return;
    // Rest at the old height for a frame, then ease to the new one; once
    // there, hug the list again so typing narrows it at once.
    box.h(from).flush();
    box.measure();
    let settle = environment.services.scheduler.frame(() => {
      box.motion(["height"], SLIDE_MS, "ease-out").h(to);
      settle = environment.services.scheduler.delay(SLIDE_MS, () => {
        this.#cancelHeight = null;
        if (box.lifecycle === "mounted") box.motion([], 0).h("auto");
      });
    });
    this.#cancelHeight = () => {
      settle();
      box.motion([], 0).h("auto");
    };
  }

  #open(environment: UiEnvironment): this {
    const focus = captureFocus(environment);
    const offKeys = environment.services.keyboard.push("command-palette", (e) => {
      if (e.kind !== "down") return;
      return this.#key(e.key);
    });
    this.openOverlay(environment);
    this.onDismiss((reason) => {
      offKeys();
      this.#cancelHeight?.();
      this.#closed = true;
      this.#endScope();
      // A press elsewhere puts the focus where it pressed; a pick or Escape
      // gives it back to the widget that had it.
      if (reason !== "outside") restoreFocus(focus);
    });
    const end = this.#input.getValue().length;
    this.#input.focus().setTextSelection({ start: end, end });
    return this;
  }

  #key(key: string): boolean {
    const chosen = this.#chosen.get();
    const empty = this.#commandQuery() === "";
    switch (key) {
      case "ArrowDown":
        this.#move(1);
        break;
      case "ArrowUp":
        this.#move(-1);
        break;
      case "PageDown":
        this.#move(10);
        break;
      case "PageUp":
        this.#move(-10);
        break;
      case "Enter":
        if (chosen !== null) this.pick(chosen);
        return true;
      case "ArrowRight": {
        const row = chosen === null ? undefined : this.#shown.get()[chosen];
        if (!row?.entry.opens || !row.pick) return false;
        // Inside typed text → moves the caret; at its end it opens the row.
        if (!empty) {
          const caret = this.#input.getSelection();
          const end = this.#query.get().length;
          if (caret && (caret.from !== caret.to || caret.to < end)) return false;
        }
        row.pick();
        return true;
      }
      case "ArrowLeft":
      case "Backspace":
        if (!empty || this.depth() <= 1) return false;
        this.back();
        return true;
      default:
        return false;
    }
    const now = this.#chosen.get();
    if (now !== null) this.#list.childNodes[now]?.scrollIntoView();
    return true;
  }

  /** Puts the keys on the first row that can be picked, past a back row, and
   *  scrolls the list to its top. The curated root with nothing typed
   *  chooses no row: Enter there does nothing until the user types or
   *  arrows (an accidental Enter must not run Undo). */
  #chooseFirst(): void {
    const shown = untrack(() => this.#shown.get());
    const curated = untrack(
      () =>
        this.#stack.get().length === 1 &&
        this.#activeSearch() === undefined &&
        this.#commandQuery().trim() === "",
    );
    let first = shown.findIndex((row) => row.pick !== null && row.entry.kind !== "back");
    if (first < 0) first = shown.findIndex((row) => row.pick !== null);
    this.#chosen.set(curated || first < 0 ? null : first);
    // A new list or a new query starts at its top (a pushed list's back row
    // too), never at the scroll the last one was left at.
    const list = this.#constructionList();
    if (list?.lifecycle === "mounted") list.scrollTo(0, 0);
  }

  /** Moves the choice by `by` pickable rows. */
  #move(by: number): void {
    const pickable = this.#shown.get().flatMap((shown, i) => (shown.pick ? [i] : []));
    if (!pickable.length) return;
    const now = this.#chosen.get();
    const at = now === null ? -1 : pickable.indexOf(now);
    this.#chosen.set(requiredItem(pickable, Math.max(0, Math.min(pickable.length - 1, at + by))));
  }

  /** What the field holds when it shows a list of commands: `>` when a
   *  search takes the plain query, else nothing. */
  #rootText(): string {
    return this.#plain ? COMMANDS_PREFIX : "";
  }

  /** The search the query reaches now: one its prefix names, else the plain
   *  one at the root unless the query names the commands. */
  #activeSearch(): PaletteSearch | undefined {
    const query = this.#query.get();
    const prefixed = this.#searches.find(
      (search) => search.getPrefix() !== "" && query.startsWith(search.getPrefix()),
    );
    if (prefixed) return prefixed;
    if (!this.#plain || query.startsWith(COMMANDS_PREFIX)) return undefined;
    return this.#stack.get().length > 1 ? undefined : this.#plain;
  }

  /** The text the commands are searched with: the query less its `>`. */
  #commandQuery(): string {
    const query = this.#query.get();
    return this.#plain && query.startsWith(COMMANDS_PREFIX)
      ? query.slice(COMMANDS_PREFIX.length).trimStart()
      : query;
  }

  /** Closes the palette (the focus goes back), then runs what was picked. */
  #finish(run: () => unknown, command?: Command): void {
    const environment = this.environment;
    this.close();
    if (command && environment) {
      withCommandCompletionOwner(command, environment.retirement, () => {
        run();
        return true;
      });
      return;
    }
    const result: unknown = run();
    if (result instanceof Promise) {
      const operation: Promise<unknown> = result;
      if (environment) environment.retirement.own(operation.then(() => {}));
      else observeActionFailure(operation, "[command-palette] action rejected:");
    }
  }

  #pushMenu(title: string, source: NonNullable<MenuItem["items"]>): void {
    const request = ++this.#request;
    void sourceRows(source).then((rows) => {
      if (request === this.#request && this.lifecycle === "mounted")
        this.push(menuSubmenuList(title, rows));
    });
  }

  /** What the palette shows for the current list and query. */
  #compute(): readonly Shown[] {
    const stack = this.#stack.get();
    const top = stack.at(-1);
    if (!top) return [];
    const query = this.#query.get();
    const search = this.#activeSearch();
    const commands = this.#commandQuery();
    if (search) {
      const text = query.slice(search.getPrefix().length).trimStart();
      return fuzzyFilter(text, search.getItems(), (item) => item.label)
        .slice(0, QUICK_OPEN_MAX_ROWS)
        .map(({ item, marks }) => ({
          entry: { ...FLAT, ...item, kind: "search" },
          marks,
          pick: item.disabled
            ? null
            : () => {
                this.#finish(() => {
                  paletteSearchPicked(search, item.id);
                });
              },
        }));
    }
    if (commands.trim() === "") return top.rows.map((row) => this.#row(row));
    const scope = stack.length > 1 ? top : "everything";
    return searchRows(commands, scope, this.#options.window)
      .slice(0, QUICK_OPEN_MAX_ROWS)
      .map((hit) => ({
        ...(hit.row.kind === "command"
          ? this.#command(hit.row.command, hit.label, true)
          : this.#menuRow(hit.row.row, hit.label)),
        marks: hit.marks,
      }));
  }

  #row(row: PaletteRow): Shown {
    switch (row.kind) {
      case "command":
        return this.#command(row.command, row.command.getLabel(), false);
      case "menu":
        return this.#menuRow(row.row, row.row.label ?? "");
      case "header":
        return { entry: { ...FLAT, kind: "header", label: row.text }, marks: [], pick: null };
      case "separator":
        return { entry: { ...FLAT, kind: "separator", label: "" }, marks: [], pick: null };
      case "back":
        // The list's title: where the user is, and the way back out.
        return {
          entry: {
            ...FLAT,
            kind: "back",
            label: this.#stack.get().at(-1)?.title ?? "",
            icon: "chevron-left",
          },
          marks: [],
          pick: () => this.back(),
        };
      case "group": {
        const { group } = row;
        return {
          entry: {
            ...FLAT,
            kind: "group",
            label: group.title,
            ...(group.icon ? { icon: group.icon } : {}),
            opens: true,
          },
          marks: [],
          pick: () => this.push(groupList(group)),
        };
      }
    }
  }

  /** A command's row; search results show its group as detail. */
  #command(command: Command, label: string, detail: boolean): Shown {
    const enabled = command.isEnabled();
    const icon = command.getIcon();
    const hint = command.shortcutHint();
    const group = command.getGroup();
    const submenu = command.getSubmenu();
    const pick = !enabled
      ? null
      : command.getChildren().length
        ? () => void this.push(submenuList(command))
        : submenu
          ? () => {
              this.#pushMenu(command.getLabel(), submenu);
            }
          : () => {
              this.#finish(() => command.run(), command);
            };
    return {
      entry: {
        kind: "command",
        label,
        ...(icon ? { icon } : {}),
        ...(hint ? { shortcut: hint } : {}),
        ...(detail && group ? { detail: group } : {}),
        checked: command.isChecked() === true,
        ...(command.getIndicator() === "radio" ? { indicator: "radio" as const } : {}),
        disabled: !enabled,
        opens: rowOpens({ kind: "command", command }),
      },
      marks: [],
      pick,
    };
  }

  /** A `Menu` submenu row's row. */
  #menuRow(item: MenuItem, label: string): Shown {
    const run = item.action ?? item.run;
    const items = item.items;
    const pick = item.disabled
      ? null
      : items !== undefined
        ? () => {
            this.#pushMenu(item.label ?? "", items);
          }
        : run
          ? () => {
              this.#finish(run);
            }
          : null;
    return {
      entry: {
        kind: "menu",
        label,
        ...(item.iconName ? { icon: item.iconName } : {}),
        ...(item.shortcut ? { shortcut: item.shortcut } : {}),
        checked: !!item.indicator && !!item.current,
        ...(item.indicator === "radio" ? { indicator: "radio" as const } : {}),
        disabled: !!item.disabled,
        opens: items !== undefined,
      },
      marks: [],
      pick,
    };
  }

  /** Fills one list row: a rule, a header, or a quick-open row. */
  #fill(index: number, row: ListViewRow): void {
    const shown = itemAt(
      untrack(() => this.#shown.get()),
      index,
    );
    if (!shown) return;
    const { entry, marks } = shown;
    if (entry.kind === "separator") {
      row
        .plain()
        .padY(3)
        .child(new Box().h(1).grow().background(foregroundColor(0.15)));
    } else if (entry.kind === "header") {
      // Lined up with the labels under it, past their glyph slot.
      row
        .plain()
        .padL(QUICK_OPEN_LABEL_INSET)
        .padR(10)
        .padT(6)
        .padB(2)
        .child(new Text(entry.label).style("section"));
    } else if (entry.kind === "back") {
      // Not a command: the list's title bar, dim, with the way back before
      // it (a rule follows it in every pushed list).
      row
        .gap(6)
        .padY(3)
        .foreground(foregroundColor(0.6))
        .selectedStyle(new Style().background(accentColor(0.28)).foreground(foregroundColor()))
        .leading(new Icon("chevron-left").w(14).h(14).flexNone())
        .child(new Text(entry.label).style("section").ellipsis().minW(0).grow());
    } else fillQuickOpenRow(row, { ...entry, id: String(index) }, marks, { glyphSlot: true });
  }
}

/**
 * Opens a Command Palette on the desktop's floating layer: the window's
 * curated list, searchable, in the menu band.
 */
export function openCommandPalette(
  options: CommandPaletteOptions,
  environment: UiEnvironment,
): CommandPalette {
  return makePalette(options, environment);
}
