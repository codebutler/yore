// Fluent semantic widgets backed by the retained kernel (#950).
//
// This is the DOM-free authoring surface used while the legacy toolkit moves
// family-by-family onto RetainedNode. Every method records typed state or a
// typed event handler; construction performs no platform work.

import type {
  PaintRecipe,
  RetainedEvent,
  RetainedEventResponse,
  ThemeColor,
  WidgetKind,
} from "../platform/renderer/types.ts";
import { effect, root as ownerRoot, type ReadSignal, type Signal } from "./reactive.ts";
import { RetainedKeyedChildren, RetainedNode } from "./retained.ts";
import type { WindowChrome } from "./toolkit.ts";

export type PressSample = Extract<RetainedEvent, { type: "press" }>;

const insets = (top: number, right = top, bottom = top, left = right) => ({
  top,
  right,
  bottom,
  left,
});

export const rAccent = (opacity = 1): ThemeColor => ({ token: "accent", opacity });
export const rForeground = (opacity = 1): ThemeColor => ({ token: "foreground", opacity });
export const rWarning = (opacity = 1): ThemeColor => ({ token: "warning", opacity });
export const rWindow = (): ThemeColor => ({ token: "window" });
export const rTransparent = (): ThemeColor => ({ rgb: [0, 0, 0], opacity: 0 });

export class RWidget extends RetainedNode {
  constructor(kind: WidgetKind, recipe: PaintRecipe = "plain") {
    super(kind);
    this.paint({ recipe });
  }

  child(child: RetainedNode): this {
    return this.append(child);
  }

  addChildren(children: readonly RetainedNode[]): this {
    for (const child of children) this.append(child);
    return this;
  }

  children(children: readonly RetainedNode[]): this {
    return this.addChildren(children);
  }

  text(value: string): this {
    return this.content({ text: value });
  }

  bindText(value: ReadSignal<string>): this {
    return this.own(effect(() => this.content({ text: value.get() })));
  }

  tooltip(value: string): this {
    return this.content({ tooltip: value });
  }

  ariaLabel(value: string): this {
    return this.semantics({ label: value });
  }

  flexRow(): this {
    return this.layout({ mode: "row", align: "center" });
  }

  flexCol(): this {
    return this.layout({ mode: "column" });
  }

  items(value: "start" | "center" | "end" | "stretch"): this {
    return this.layout({ align: value });
  }

  justify(value: "start" | "center" | "end" | "between" | "around"): this {
    return this.layout({ justify: value });
  }

  fill(): this {
    return this.layout({ width: { unit: "fill" }, height: { unit: "fill" } });
  }

  grow(value = 1): this {
    return this.layout({ grow: value, shrink: 1 });
  }

  shrink(value = 1): this {
    return this.layout({ shrink: value });
  }

  w(value: number): this {
    return this.layout({ width: { unit: "px", value } });
  }

  h(value: number): this {
    return this.layout({ height: { unit: "px", value } });
  }

  minW(value: number): this {
    return this.layout({ minWidth: { unit: "px", value } });
  }

  minH(value: number): this {
    return this.layout({ minHeight: { unit: "px", value } });
  }

  gap(value: number): this {
    return this.layout({ gap: value });
  }

  p(value: number): this {
    return this.layout({ padding: insets(value) });
  }

  padding(value: number): this {
    return this.p(value);
  }

  padX(value: number): this {
    const current = this.state.layout.padding ?? insets(0);
    return this.layout({ padding: { ...current, left: value, right: value } });
  }

  padY(value: number): this {
    const current = this.state.layout.padding ?? insets(0);
    return this.layout({ padding: { ...current, top: value, bottom: value } });
  }

  scrollY(): this {
    return this.layout({ overflowY: "auto" });
  }

  rounded(value: number): this {
    return this.paint({ radius: value });
  }

  color(value: ThemeColor): this {
    return this.paint({ foreground: value });
  }

  bg(value: ThemeColor): this {
    return this.paint({ background: value });
  }

  opacity(value: number): this {
    return this.paint({ opacity: value });
  }

  size(value: number): this {
    return this.paint({ typography: { ...this.state.paint.typography, size: value } });
  }

  lineHeight(value: number): this {
    return this.paint({ typography: { ...this.state.paint.typography, lineHeight: value } });
  }

  nowrap(): this {
    return this.paint({ typography: { ...this.state.paint.typography, nowrap: true } });
  }

  strike(): this {
    return this.paint({ typography: { ...this.state.paint.typography, strike: true } });
  }

  wrapAnywhere(): this {
    return this.paint({ typography: { ...this.state.paint.typography, wrapAnywhere: true } });
  }

  italic(): this {
    return this.paint({ typography: { ...this.state.paint.typography, italic: true } });
  }

  cursor(value: "default" | "pointer" | "text" | "grab" | "grabbing" | "move"): this {
    return this.paint({ cursor: value });
  }

  bindVisible(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.layout({ hidden: !value.get() })));
  }

  onClick(handler: (sample: PressSample) => RetainedEventResponse | void): this {
    return this.onPress(handler);
  }

  onDoubleClick(handler: (sample: PressSample) => RetainedEventResponse | void): this {
    return this.onPress((sample) => (sample.clickCount > 1 ? handler(sample) : undefined));
  }
}

export class RBox extends RWidget {
  constructor(recipe: PaintRecipe = "plain") {
    super("box", recipe);
  }
}

export class RRow extends RWidget {
  constructor() {
    super("row");
    this.flexRow();
  }
}

export class RColumn extends RWidget {
  constructor() {
    super("column");
    this.flexCol();
  }
}

export class RScrollView extends RWidget {
  constructor() {
    super("scroll-view", "scroll-region");
    this.flexCol().scrollY();
  }
}

export class RWindow extends RWidget {
  constructor(private readonly chrome: WindowChrome) {
    super("application-window", "window");
    this.flexCol().fill();
  }

  title(value: string): this {
    this.chrome.setTitle(value);
    return this;
  }

  onKey(handler: Parameters<WindowChrome["onKey"]>[0]): this {
    this.chrome.onKey(handler);
    return this;
  }
}

export class RLabel extends RWidget {
  constructor(text?: string) {
    super("label");
    if (text !== undefined) this.text(text);
  }
}

export class RIcon extends RWidget {
  constructor(name: string) {
    super("icon");
    this.content({ icon: name }).semantics({ focusable: false });
  }
}

export class RButton extends RWidget {
  constructor(recipe: "button" | "ghost-button" | "segmented-item" = "button") {
    super("button", recipe);
    this.control({ enabled: true }).semantics({ role: "button" });
  }

  bindDisabled(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.control({ enabled: !value.get() })));
  }

  bindPressed(value: ReadSignal<boolean>): this {
    return this.own(effect(() => this.semantics({ pressed: value.get() })));
  }
}

export class RInput extends RWidget {
  constructor() {
    super("text-field", "input");
    this.control({ enabled: true });
  }

  value(value: string): this {
    return this.control({ value });
  }

  placeholder(value: string): this {
    return this.control({ placeholder: value });
  }

  maxLen(value: number): this {
    return this.control({ maxLength: value });
  }

  autocomplete(value: "on" | "off"): this {
    return this.control({ autocomplete: value });
  }

  autocapitalize(value: "none" | "sentences" | "words" | "characters"): this {
    return this.control({ autocapitalize: value });
  }

  spellcheck(value: boolean): this {
    return this.control({ spellcheck: value });
  }

  onValue(handler: (value: string) => void): this {
    return this.onInput(handler);
  }

  onInput(handler: (value: string) => void): this {
    return this.onInputEvent((event) => handler(event.value));
  }

  onEnter(handler: (value: string) => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Enter") return;
      handler(this.state.control.value ?? "");
      return { type: "consume" };
    });
  }

  onEscape(handler: () => void): this {
    return this.onKeyEvent((event) => {
      if (event.kind !== "down" || event.key !== "Escape") return;
      handler();
      return { type: "consume" };
    });
  }

  onBlurValue(handler: (value: string) => void): this {
    return this.onBlur(handler);
  }

  onBlur(handler: (value: string) => void): this {
    return this.onFocusEvent((event) => {
      if (!event.focused) handler(this.state.control.value ?? "");
    });
  }

  clearValue(): this {
    return this.control({ value: "" });
  }

  clear(): this {
    return this.clearValue();
  }

  autofocus(): this {
    queueMicrotask(() => {
      if (this.lifecycle === "mounted") this.focus();
    });
    return this;
  }
}

export class RListRow extends RBox {
  constructor() {
    super("list-row");
  }
}

export class RStatusBar extends RBox {
  constructor() {
    super("status-bar");
  }
}

export class RSegmented<T extends string> extends RBox {
  constructor(options: readonly { value: T; label: string }[], current: Signal<T>) {
    super("segmented-bar");
    for (const option of options) {
      const selected: ReadSignal<boolean> = { get: () => current.get() === option.value };
      this.child(
        new RButton("segmented-item")
          .text(option.label)
          .bindPressed(selected)
          .onClick(() => current.set(option.value)),
      );
    }
  }
}

export function bindRetained(render: () => RetainedNode): RBox {
  const slot = new RBox();
  let current: RetainedNode | null = null;
  slot.own(
    effect(() => {
      current?.dispose();
      current = render();
      slot.replaceChildren([current]);
    }),
  );
  return slot;
}

export function bindKeyed<T, K>(
  parent: RetainedNode,
  source: ReadSignal<readonly T[]>,
  key: (value: T) => K,
  create: (value: T) => RetainedNode,
): RetainedNode {
  const keyed = new RetainedKeyedChildren<T, K>();
  parent.own(keyed.dispose.bind(keyed));
  parent.own(
    effect(() => {
      parent.replaceChildren(
        keyed.reconcile(source.get(), key, (value) => {
          let node!: RetainedNode;
          let dispose!: () => void;
          ownerRoot((scopeDispose) => {
            dispose = scopeDispose;
            node = create(value);
          });
          return { node, dispose };
        }),
      );
    }),
  );
  return parent;
}

export function each<T>(
  source: ReadSignal<readonly T[]>,
  create: (value: T) => RetainedNode,
): RBox {
  return bindKeyed(new RBox(), source, (value) => value, create) as RBox;
}

// Stage-1 compatibility surface: these are the existing semantic authoring
// names, backed by retained state. The R-prefixed names remain temporarily for
// already-landed kernel fixtures and disappear once the family migration is
// complete.
export {
  RWidget as Widget,
  RWindow as Window,
  RBox as Box,
  RRow as Row,
  RColumn as Column,
  RScrollView as ScrollView,
  RLabel as Label,
  RIcon as Icon,
  RButton as Button,
  RInput as Input,
  RListRow as ListRow,
  RStatusBar as StatusBar,
  RSegmented as Segmented,
  bindRetained as bindWidget,
  rAccent as accent,
  rForeground as fg,
  rWarning as warn,
  rWindow as bgWindow,
  rTransparent as transparent,
};
