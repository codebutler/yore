// One document tab: its record shape and its row in a DocumentLayout group's
// strip — icon, title, dirty dot, close button, middle-click close,
// Enter/Space activation. The group frame owns what a drag means (it captures
// the pointer), and every close is a REQUEST.

import { computed, effect, untrack, type ReadSignal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Dot } from "./dot.ts";
import { GhostButton } from "./ghost-button.ts";
import { Icon } from "./icon.ts";
import { Label } from "./label.ts";
import { ch, foregroundColor, inheritColor, inputColor } from "./widget.ts";

/** One tab's value shape. Titles and dirty flags may be signals so a live
 *  rename (a shell's OSC title, an editor's dirty bit) updates in place
 *  without replacing the record — identity retention is what keeps the row's
 *  widgets, and any drag in flight, alive. */
export interface DocumentTab {
  readonly id: string;
  readonly title: string | ReadSignal<string>;
  /** `px-` icon name (bare names work too, like every Icon consumer); a
   *  signal repaints the row's icon as it changes (a loading page). */
  readonly icon?: string | ReadSignal<string>;
  readonly dirty?: boolean | ReadSignal<boolean>;
  /** Default true. A non-closable tab shows no close affordance and ignores
   *  middle-click. */
  readonly closable?: boolean;
  readonly tooltip?: string;
}

export interface DocumentTabRowOptions {
  readonly active: ReadSignal<boolean>;
  /** Paint the active tab at full strength (its group has the focus).
   *  Default true; a lone well is always strong. */
  readonly strong?: ReadSignal<boolean>;
  activate(): void;
  close(): void;
  /** Called after each title change: a live rename changes the row's width
   *  without resizing the strip, so its overflow must be re-measured. */
  titleChanged(): void;
}

/** The parts a caller may need beyond the row itself (a group frame makes
 *  the label and icon grips too). */
export interface DocumentTabRowParts {
  readonly row: Box;
  readonly label: Label;
  readonly icon: Icon | null;
  readonly dirty: Dot;
}

export function readTabTitle(tab: DocumentTab): ReadSignal<string> {
  const title = tab.title;
  return typeof title === "string" ? { get: () => title } : title;
}

function readFlag(value: boolean | ReadSignal<boolean> | undefined): ReadSignal<boolean> {
  if (value === undefined) return { get: () => false };
  return typeof value === "boolean" ? { get: () => value } : value;
}

export function documentTabRow(
  tab: DocumentTab,
  options: DocumentTabRowOptions,
): DocumentTabRowParts {
  const title = readTabTitle(tab);
  const dirty = readFlag(tab.dirty);
  const closable = tab.closable !== false;
  const strong = options.strong ?? { get: () => true };

  const row = new Box()
    .flexRow()
    .gap(6)
    .padL(10)
    .padR(8)
    .padY(4)
    .flexNone()
    .borderRight(foregroundColor(0.15))
    .color(foregroundColor(0.55))
    .cursor("pointer")
    .semantics({ role: "tab", focusable: true });
  if (tab.tooltip) row.tooltip(tab.tooltip);
  const iconSource = tab.icon;
  const icon = !iconSource
    ? null
    : typeof iconSource === "string"
      ? new Icon(iconSource).size(13).opacity(0.7)
      : new Icon(untrack(() => iconSource.get())).bindName(iconSource).size(13).opacity(0.7);
  if (icon) row.child(icon);
  const label = new Label().bindText(title).size(15).maxW(ch(16)).ellipsis();
  // The active tab of a group without the focus keeps its face, a step
  // quieter, so the focused group reads at a glance.
  label.bindOpacity(computed(() => (options.active.get() && !strong.get() ? 0.8 : 1)));
  row.child(label);
  const dot = new Dot(6)
    .bg(foregroundColor(0.75))
    .bindHidden(computed(() => !dirty.get()))
    .lineAlign("middle");
  row.child(dot);
  if (closable) row.child(closeButton(options.close));
  row
    .hover((style) => style.color(foregroundColor(0.85)).bg(foregroundColor(0.05)))
    .selected(options.active, (style) => style.color(foregroundColor(1)).bg(inputColor()))
    .onClick(() => options.activate())
    .onKeyEvent((event) => {
      if (event.kind !== "down" || (event.key !== "Enter" && event.key !== " ")) return;
      options.activate();
      return { type: "consume" };
    })
    .onPointerPress((event) => {
      // Middle-click closes — another REQUEST, never a local removal.
      if (event.button !== 1 || !closable) return;
      event.preventDefault();
      event.consume();
      options.close();
    });
  row.own(
    effect(() => {
      title.get();
      options.titleChanged();
    }),
  );
  return { row, label, icon, dirty: dot };
}

function closeButton(close: () => void): GhostButton {
  return (
    new GhostButton()
      .w(16)
      .h(16)
      .padX(0)
      .rounded(3)
      .inlineFlex()
      .justify("center")
      .color(inheritColor())
      .opacity(0.55)
      .hover((style) => style.opacity(1).bg(foregroundColor(0.15)))
      .tabIndex(-1)
      .ariaLabel("Close tab")
      .child(new Icon("close").size(12))
      // pointerdown (not click) so the tab isn't activated first.
      .onPointerPress((event) => {
        event.preventDefault();
        event.consume();
        close();
      })
  );
}
