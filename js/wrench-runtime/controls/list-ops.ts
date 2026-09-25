// A ListBox's or ComboBox's items and selection as code sees them (M1.10):
// pure, bun-tested. The live `items` sequence (prelude.ts's WrenchItems_)
// sends one op at a time through the control's internal listOp_; this
// applies it to the control's stored state (items newline-joined, the
// selected index).

import type { JsonValue } from "../../../sdk/std/json-value.ts";
import { listItems, type ControlStore } from "./instance.ts";
import type { PropValue } from "./types.ts";

/** A ListBox's or ComboBox's items as code sees them (M1.10): the texts in
 *  the order shown (sorted when Sorted is on) and which one is selected
 *  (null: none). */
export interface ListState {
  readonly items: readonly string[];
  readonly selectedIndex: number | null;
  readonly sorted: boolean;
}

/** The ops the Wren side's items proxy and selection accessors send. */
export type ListOp =
  | "items.count"
  | "items.get"
  | "items.set"
  | "items.add"
  | "items.insert"
  | "items.removeAt"
  | "items.clear"
  | "items.indexOf"
  | "items.all"
  | "items.replace"
  | "selectedIndex"
  | "selectedIndex="
  | "selected"
  | "selected=";

export const LIST_OPS: ReadonlySet<string> = new Set<ListOp>([
  "items.count",
  "items.get",
  "items.set",
  "items.add",
  "items.insert",
  "items.removeAt",
  "items.clear",
  "items.indexOf",
  "items.all",
  "items.replace",
  "selectedIndex",
  "selectedIndex=",
  "selected",
  "selected=",
]);

/** One list op over a list's state. Indexes count from 0 in the order shown.
 *  With Sorted on, an item lands where sorting puts it (insert's index only
 *  orders it among equals), and the selection follows its item. Throws an
 *  Error whose message becomes the Wren runtime error. */
export function listOp(
  owner: string,
  state: ListState,
  op: string,
  args: readonly JsonValue[],
): { state: ListState; result: JsonValue } {
  const items = state.items;
  const text = (value: unknown, what: string): string => {
    if (typeof value !== "string") throw new Error(`${owner}.${what}: an item is text.`);
    if (value.includes("\n")) throw new Error(`${owner}.${what}: an item is one line.`);
    return value;
  };
  const index = (value: unknown, what: string, end = items.length - 1): number => {
    const n = typeof value === "number" ? value : NaN;
    if (!Number.isInteger(n) || n < 0 || n > end)
      throw new Error(
        `${owner}.${what}: ${String(value)} is not an index of the list (0 to ${end}).`,
      );
    return n;
  };
  /** A new item list, sorted when asked, with the selection kept on the
   *  item it was on (moved by `shift` when that item moved without sorting). */
  const next = (list: string[], selected: number | null): ListState => {
    if (!state.sorted) return { ...state, items: list, selectedIndex: selected };
    const chosen = selected === null ? null : list[selected]!;
    const order = list.map((item, at) => ({ item, at }));
    order.sort((a, b) => a.item.localeCompare(b.item) || a.at - b.at);
    const at = selected === null ? -1 : order.findIndex((o) => o.at === selected);
    return {
      ...state,
      items: order.map((o) => o.item),
      selectedIndex: chosen === null || at < 0 ? null : at,
    };
  };
  const sel = state.selectedIndex;
  switch (op) {
    case "items.count":
      return { state, result: items.length };
    case "items.all":
      return { state, result: [...items] };
    case "items.get":
      return { state, result: items[index(args[0], "items[]")]! };
    case "items.indexOf": {
      const at = items.indexOf(String(args[0]));
      return { state, result: at };
    }
    case "items.set": {
      const at = index(args[0], "items[]=");
      const list = [...items];
      list[at] = text(args[1], "items[]=");
      return { state: next(list, sel), result: null };
    }
    case "items.add":
      return { state: next([...items, text(args[0], "items.add")], sel), result: null };
    case "items.insert": {
      const at = index(args[0], "items.insert", items.length);
      const list = [...items.slice(0, at), text(args[1], "items.insert"), ...items.slice(at)];
      return { state: next(list, sel !== null && sel >= at ? sel + 1 : sel), result: null };
    }
    case "items.removeAt": {
      const at = index(args[0], "items.removeAt");
      const list = items.filter((_, i) => i !== at);
      const selected = sel === null || sel === at ? null : sel > at ? sel - 1 : sel;
      return { state: next(list, selected), result: items[at]! };
    }
    case "items.clear":
      return { state: { ...state, items: [], selectedIndex: null }, result: null };
    case "items.replace": {
      if (!Array.isArray(args[0])) throw new Error(`${owner}.items: give it a list of items.`);
      const list = args[0].map((v) => text(v, "items"));
      return { state: next(list, null), result: null };
    }
    case "selectedIndex":
      return { state, result: sel };
    case "selectedIndex=": {
      const at = args[0] === null ? null : index(args[0], "selectedIndex");
      return { state: { ...state, selectedIndex: at }, result: null };
    }
    case "selected":
      return { state, result: sel === null ? null : items[sel]! };
    case "selected=": {
      if (args[0] === null) return { state: { ...state, selectedIndex: null }, result: null };
      const at = items.indexOf(String(args[0]));
      if (at < 0) throw new Error(`${owner}.selected: "${String(args[0])}" is not in the list.`);
      return { state: { ...state, selectedIndex: at }, result: null };
    }
    default:
      throw new Error(`${owner} has no ${op}.`);
  }
}

/** A list control's state from its live values (`items` newline-joined). */
export function listStateOf(values: { get(key: string): unknown }): ListState {
  const raw = values.get("items");
  const sorted = values.get("sorted") === true;
  const items = listItems(typeof raw === "string" ? raw : "", sorted);
  const n = values.get("selectedIndex");
  return {
    items,
    selectedIndex: typeof n === "number" && n >= 0 && n < items.length ? n : null,
    sorted,
  };
}

/** A list's new items and selection, written to its stored values. */
function apply(store: ControlStore, next: ListState): void {
  const items = next.items.join("\n");
  const changes: Record<string, PropValue> = {};
  if (store.get("items") !== items) changes.items = items;
  if (store.get("selectedIndex") !== next.selectedIndex) changes.selectedIndex = next.selectedIndex;
  if (Object.keys(changes).length) store.set(changes);
}

/** A ListBox's or ComboBox's own host members over its stored values: the
 *  selection, Sorted (the selection stays on its item), and the items'
 *  operations. `owner` names the control in an error. */
export function listMembers(store: ControlStore, owner: () => string) {
  const op = (name: string, args: readonly JsonValue[]) => {
    const before = listStateOf(store);
    const out = listOp(owner(), before, name, args);
    if (out.state !== before) apply(store, out.state);
    return out.result;
  };
  return {
    props: {
      selectedIndex: {
        get: () => listStateOf(store).selectedIndex,
        set: (value: number | null) => void op("selectedIndex=", [value]),
      },
      selected: {
        get: () => op("selected", []) as string | null,
        set: (value: string | null) => void op("selected=", [value]),
      },
      sorted: {
        get: () => store.get("sorted") === true,
        set: (value: boolean) => {
          const chosen = listStateOf(store);
          store.set({ sorted: value });
          if (chosen.selectedIndex === null) return;
          const now = listStateOf(store);
          apply(store, {
            ...now,
            selectedIndex: now.items.indexOf(chosen.items[chosen.selectedIndex]!),
          });
        },
      },
    },
    methods: {
      listOp_: ({ op: name, args }: { op: string; args: JsonValue[] }) => op(name, args),
    },
  };
}
