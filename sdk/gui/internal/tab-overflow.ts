// Which tabs a tab strip shows when it is too narrow for all of them (pure).
//
// The strip shows one contiguous run of tabs and lists the rest in a » menu.
// The run behaves like a scrolled view with the scroll position kept between
// reflows (`first`): it stays where it was while the selected tab is inside
// it, moves just far enough to bring the selected tab in when it is not, and
// pulls back to fill the room when the strip grows. So the selected tab is
// always shown, and stepping through tabs with the arrow keys slides the run
// one tab at a time instead of reshuffling the strip.
//
// Headless and browser-free: the widgets measure, this decides.

export interface TabOverflowInput {
  /** Each tab's laid-out width, measured with every tab shown. */
  readonly widths: readonly number[];
  /** The space between two neighbouring tabs. */
  readonly gap: number;
  /** The room the tabs have when nothing overflows. */
  readonly available: number;
  /** The room the » button takes from the tabs once it shows (its width plus
   *  the gap before it, or nothing when it sits outside the tabs' box). */
  readonly more: number;
  /** The selected tab's index; -1 when no tab is selected. */
  readonly selected: number;
  /** The first tab the previous reflow showed (the kept scroll position). */
  readonly first: number;
}

/** The visible run, inclusive at both ends. `overflowing` is false when every
 *  tab is shown (and the » button should hide). An empty strip is
 *  `{ first: 0, last: -1 }`. */
export interface TabOverflowResult {
  readonly first: number;
  readonly last: number;
  readonly overflowing: boolean;
}

/** Rounding room: a tab that misses by less than this still fits. */
const SLACK_PX = 0.5;

export function tabOverflow(input: TabOverflowInput): TabOverflowResult {
  const { widths, gap } = input;
  const n = widths.length;
  if (n === 0) return { first: 0, last: -1, overflowing: false };
  const span = (from: number, to: number): number => {
    let total = 0;
    for (let i = from; i <= to; i++) {
      const width = widths[i];
      if (width === undefined) throw new RangeError("Tab width index is out of range");
      total += width;
    }
    return total + gap * (to - from);
  };
  if (span(0, n - 1) <= input.available + SLACK_PX) {
    return { first: 0, last: n - 1, overflowing: false };
  }

  const room = input.available - input.more + SLACK_PX;
  const selected = input.selected >= 0 && input.selected < n ? input.selected : -1;
  let first = Math.min(Math.max(0, Math.floor(input.first)), n - 1);
  // Bring the selected tab in: back to it when it is before the run, forward
  // until it fits when it is past the run's end.
  if (selected >= 0) {
    if (selected < first) first = selected;
    while (first < selected && span(first, selected) > room) first += 1;
  }
  let last = Math.max(first, selected);
  while (last + 1 < n && span(first, last + 1) <= room) last += 1;
  // At the end with room to spare (the strip grew): scroll back to fill it.
  if (last === n - 1) {
    while (first > 0 && span(first - 1, last) <= room) first -= 1;
  }
  return { first, last, overflowing: true };
}

/** The indices of the tabs a result leaves out, in strip order. */
export function hiddenTabs(result: TabOverflowResult, count: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < count; i++) if (i < result.first || i > result.last) out.push(i);
  return out;
}

/** Width threshold (px) below which narrow connected tab strips scroll
 *  horizontally instead of crushing labels. */
export const TAB_STRIP_SCROLL_BELOW_PX = 520;

/** Minimum readable pixel width for a connected tab with a text label, so
 *  multi-tab property sheets never crush labels down to two letters. */
export function connectedTabMinWidth(
  labelLength: number,
  hasIcon = false,
  hasTrailing = false,
): number {
  const textEstimate = Math.ceil(Math.max(1, labelLength) * 7.2) + 26;
  const extras = (hasIcon ? 22 : 0) + (hasTrailing ? 16 : 0);
  return Math.min(116, Math.max(44, textEstimate + extras));
}

/** Whether a tab strip should use horizontal touch scrolling rather than
 *  hiding tabs behind a `»` button or shrinking connected tabs. */
export function shouldScrollTabStrip(
  width: number,
  mobile: boolean,
  preferScroll: boolean,
  threshold = TAB_STRIP_SCROLL_BELOW_PX,
): boolean {
  if (mobile) return true;
  return preferScroll && width > 0 && width <= threshold;
}
