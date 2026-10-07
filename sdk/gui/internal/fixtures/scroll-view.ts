import { Color } from "../../../std/color.ts";
import { ScrollView } from "../widgets/scroll-view.ts";
import { Box } from "../widgets/box.ts";

export function scrollViewFixture() {
  const root = new ScrollView().w(20).h(20).hideScrollbar();
  const rows = [0, 1, 2, 3].map(() => new Box().w(20).h(10).flexNone());
  root.children(rows);
  return { root, rows };
}

export const scrollAlignmentCases = [
  { block: "nearest", top: 10 },
  { block: "start", top: 20 },
  { block: "center", top: 15 },
  { block: "end", top: 10 },
] as const;

export function nestedScrollViewFixture() {
  const inner = scrollViewFixture();
  const root = new ScrollView().w(20).h(20).hideScrollbar();
  root.children([new Box().h(20).flexNone(), inner.root.flexNone(), new Box().h(20).flexNone()]);
  return { root, inner: inner.root, rows: inner.rows };
}

export const mixedOverflowCases = [
  { x: "visible", y: "visible", left: 0, top: 0 },
  { x: "visible", y: "hidden", left: 20, top: 20 },
  { x: "hidden", y: "visible", left: 20, top: 20 },
  { x: "visible", y: "auto", left: 20, top: 20 },
  { x: "scroll", y: "visible", left: 20, top: 20 },
  { x: undefined, y: "hidden", left: 20, top: 20 },
] as const;

export function mixedOverflowFixture(entry: (typeof mixedOverflowCases)[number]) {
  const root = new Box().flow("column").w(20).h(20).hideScrollbar();
  if (entry.x !== undefined) root.overflow(entry.x);
  root.overflowY(entry.y);
  const child = new Box().w(40).h(40).flexNone();
  root.child(child);
  return { root, child };
}

export const roundedOverflowPoints = [
  { x: 1, y: 1, child: false },
  { x: 3, y: 3, child: false },
  { x: 10, y: 3, child: true },
  { x: 10, y: 19, child: false },
  { x: 10, y: 10, child: true },
] as const;

export function roundedOverflowFixture() {
  const root = new Box()
    .flow("column")
    .w(20)
    .h(20)
    .overflow("hidden")
    .rounded(10)
    .border(Color.rgb(0, 0, 0), 2);
  const child = new Box().w(40).h(40).flexNone();
  root.child(child);
  return { root, child };
}

export const transformedScrollCases = ["translated", "negative", "scaled-host", "nested"] as const;

export function transformedScrollFixture(kind: (typeof transformedScrollCases)[number]) {
  const root = new Box().flow("column").w(40).h(40).items("start").overflow("hidden");
  const child = new Box()
    .w(20)
    .h(20)
    .flexNone()
    .background(Color.rgb(255, 0, 0));
  if (kind === "negative") {
    root.children([new Box().w(20).h(60).flexNone(), child.translate(0, -60)]);
  } else if (kind === "nested") {
    const parent = new Box().flow("column").w(20).h(20).flexNone().translate(0, 30);
    parent.child(child.translate(0, 30));
    root.child(parent);
  } else {
    root.child(child.translate(0, 60));
    if (kind === "scaled-host") root.scale(2).transformOrigin("left", "top");
  }
  return {
    root,
    child,
    expectedTop: kind === "negative" ? 0 : 40,
    expectedVisualTop: kind === "negative" ? 0 : kind === "scaled-host" ? 40 : 20,
  };
}
