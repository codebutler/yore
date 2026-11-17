// A list of one-line texts and which one is selected — what a ListBox and a
// Select show. Pure, bun-tested. Indexes count from 0 in the order shown:
// with `sorted` on, an item lands where sorting puts it (an insert's index
// only orders it among equals) and the selection follows its item. A bad
// argument throws an Error whose message names the call (`owner.what`).

/** The items, the selection (null: none) and whether the items are sorted. */
export interface StringListState {
  readonly items: readonly string[];
  readonly selectedIndex: number | null;
  readonly sorted: boolean;
}

export const EMPTY_STRING_LIST: StringListState = { items: [], selectedIndex: null, sorted: false };

/** Checks an item: one line of text. */
export function itemText(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`${what}: an item is text.`);
  if (value.includes("\n")) throw new Error(`${what}: an item is one line.`);
  return value;
}

/** Checks an index into `count` items (or, given `end`, up to it). */
export function itemIndex(value: unknown, count: number, what: string, end = count - 1): number {
  const n = typeof value === "number" ? value : Number.NaN;
  if (!Number.isInteger(n) || n < 0 || n > end)
    throw new Error(`${what}: ${String(value)} is not an index of the list (0 to ${String(end)}).`);
  return n;
}

/** A new item list, sorted when the state says so, with the selection kept
 *  on the item it was on. */
export function arrange(
  state: StringListState,
  list: readonly string[],
  selected: number | null,
): StringListState {
  if (!state.sorted) return { ...state, items: list, selectedIndex: selected };
  const order = list.map((item, at) => ({ item, at }));
  order.sort((a, b) => a.item.localeCompare(b.item) || a.at - b.at);
  const at = selected === null ? -1 : order.findIndex((o) => o.at === selected);
  return { ...state, items: order.map((o) => o.item), selectedIndex: at < 0 ? null : at };
}

export function addItem(state: StringListState, item: string, what: string): StringListState {
  return arrange(state, [...state.items, itemText(item, what)], state.selectedIndex);
}

export function insertItem(
  state: StringListState,
  index: number,
  item: string,
  what: string,
): StringListState {
  const at = itemIndex(index, state.items.length, what, state.items.length);
  const list = [...state.items.slice(0, at), itemText(item, what), ...state.items.slice(at)];
  const sel = state.selectedIndex;
  return arrange(state, list, sel !== null && sel >= at ? sel + 1 : sel);
}

export function setItem(
  state: StringListState,
  index: number,
  item: string,
  what: string,
): StringListState {
  const at = itemIndex(index, state.items.length, what);
  const list = [...state.items];
  list[at] = itemText(item, what);
  return arrange(state, list, state.selectedIndex);
}

export function removeItemAt(state: StringListState, index: number, what: string): StringListState {
  const at = itemIndex(index, state.items.length, what);
  const sel = state.selectedIndex;
  const selected = sel === null || sel === at ? null : sel > at ? sel - 1 : sel;
  return arrange(
    state,
    state.items.filter((_, i) => i !== at),
    selected,
  );
}

/** Replaces the items; the selection is cleared. */
export function replaceItems(
  state: StringListState,
  items: readonly string[],
  what: string,
): StringListState {
  return arrange(
    state,
    items.map((item) => itemText(item, what)),
    null,
  );
}

export function selectIndex(
  state: StringListState,
  index: number | null,
  what: string,
): StringListState {
  const at = index === null ? null : itemIndex(index, state.items.length, what);
  return { ...state, selectedIndex: at };
}

export function selectItem(
  state: StringListState,
  item: string | null,
  what: string,
): StringListState {
  if (item === null) return { ...state, selectedIndex: null };
  const at = state.items.indexOf(item);
  if (at < 0) throw new Error(`${what}: "${item}" is not in the list.`);
  return { ...state, selectedIndex: at };
}

/** Turns sorting on or off; the selection stays on its item. */
export function setSorted(state: StringListState, sorted: boolean): StringListState {
  if (sorted === state.sorted) return state;
  return arrange({ ...state, sorted }, state.items, state.selectedIndex);
}
