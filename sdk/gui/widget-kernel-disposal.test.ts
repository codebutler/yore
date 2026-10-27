import { expect, spyOn, test } from "bun:test";
import { KeyedChildren, RecordingRenderer, WidgetNode } from "./widget-kernel.ts";

function filterTime(count: number): number {
  const values = Array.from({ length: count }, (_, index) => index);
  const keyed = new KeyedChildren<number, number>();
  const host = new WidgetNode("column");
  host.replaceChildren(
    keyed.reconcile(
      values,
      (value) => value,
      () => ({
        node: new WidgetNode("row").append(new WidgetNode("text")),
      }),
    ),
  );
  const mount = host.mount(new RecordingRenderer(), "scale");
  const started = performance.now();
  keyed.reconcile(
    values.slice(0, 100),
    (value) => value,
    () => {
      throw new Error("surviving row recreated");
    },
  );
  const elapsed = performance.now() - started;
  expect(host.childNodes).toHaveLength(100);
  mount.dispose();
  return elapsed;
}

test("keyed disposal of sibling subtrees scales with the number of widgets", () => {
  // Warm the kernel and compare medians to keep one GC pause from deciding the
  // result. Repeated parent indexOf/splice/child-list copies grow near 4x here.
  filterTime(2000);
  const small: number[] = [];
  const large: number[] = [];
  for (let run = 0; run < 5; run++) {
    small.push(filterTime(4000));
    large.push(filterTime(8000));
  }
  small.sort((a, b) => a - b);
  large.sort((a, b) => a - b);
  const ratio = large[2] / small[2];
  console.info("[kernel-dispose-scale]", {
    fourThousandMs: +small[2].toFixed(1),
    eightThousandMs: +large[2].toFixed(1),
    ratio: +ratio.toFixed(2),
  });
  expect(ratio).toBeLessThan(2.3);
}, 60_000);

test("release cancellation scans the ordered queue once at flush", () => {
  const renderer = new RecordingRenderer();
  const host = new WidgetNode("column");
  const mount = host.mount(renderer, "release-batch");
  const root = host._root;
  if (!root) throw new Error("mounted root missing");
  const ids = Array.from({ length: 200 }, () => new WidgetNode("row").id);
  const filter = spyOn(Array.prototype, "filter");
  try {
    for (const id of ids) {
      root.queue({ type: "release", id, preserve: true });
      root.queue({ type: "dispose", id });
    }
    expect(filter).toHaveBeenCalledTimes(0);
    mount.flush();
    expect(filter).toHaveBeenCalledTimes(1);
  } finally {
    filter.mockRestore();
  }
  const patches = renderer.batches.flat();
  expect(patches.filter((patch) => patch.type === "release")).toHaveLength(0);
  expect(patches.filter((patch) => patch.type === "dispose")).toHaveLength(ids.length);
  mount.dispose();
});
