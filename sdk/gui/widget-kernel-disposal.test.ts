import { TestWidgetNode } from "./internal/test-widget-node.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, spyOn, test } from "bun:test";
import { KeyedChildren, RecordingRenderer, WidgetNode } from "./widget-kernel.ts";

function filterOperations(count: number): {
  count: number;
  elapsedMs: number;
  reads: number;
  writes: number;
  indexOfs: number;
  splices: number;
  slices: number;
} {
  const values = Array.from({ length: count }, (_, index) => index);
  const keyed = new KeyedChildren<number, number>();
  const host = new TestWidgetNode("column");
  host.replaceChildren(
    keyed.reconcile(
      values,
      (value) => value,
      () => ({
        node: new TestWidgetNode("row").append(new TestWidgetNode("text")),
      }),
    ),
  );
  const mount = widgetKernel(host).mount(new RecordingRenderer(), "scale");
  const siblings = host.childNodes;
  const operations = { reads: 0, writes: 0, indexOfs: 0, splices: 0, slices: 0 };
  const observed = new Proxy(siblings, {
    get(target, key, receiver): unknown {
      if (typeof key === "string") {
        if (/^(0|[1-9]\d*)$/.test(key)) {
          operations.reads++;
          // Fail promptly if a regression starts scanning the whole list per row.
          if (operations.reads > count * 3) throw new Error("repeated parent child scans");
        } else if (key === "indexOf") operations.indexOfs++;
        else if (key === "splice") operations.splices++;
        else if (key === "slice") operations.slices++;
      }
      return Reflect.get(target, key, receiver);
    },
    set(target, key, value, receiver) {
      if (typeof key === "string" && /^(0|[1-9]\d*)$/.test(key)) operations.writes++;
      return Reflect.set(target, key, value, receiver);
    },
  });
  (host as { childNodes: WidgetNode[] }).childNodes = observed;
  let elapsedMs: number;
  try {
    const started = performance.now();
    keyed.reconcile(
      values.slice(0, 100),
      (value) => value,
      () => {
        throw new Error("surviving row recreated");
      },
    );
    elapsedMs = performance.now() - started;
    expect(host.childNodes).toHaveLength(100);
  } finally {
    (host as { childNodes: WidgetNode[] }).childNodes = siblings;
    mount.dispose();
  }
  return { count, elapsedMs, ...operations };
}

test("keyed disposal compacts the parent once regardless of sibling count", () => {
  const small = filterOperations(4000);
  const large = filterOperations(8000);
  console.info("[kernel-dispose-scale]", {
    fourThousandMs: +small.elapsedMs.toFixed(1),
    eightThousandMs: +large.elapsedMs.toFixed(1),
    fourThousandReads: small.reads,
    eightThousandReads: large.reads,
  });
  for (const result of [small, large]) {
    expect(result.reads).toBeLessThanOrEqual(result.count + 100);
    expect(result.writes).toBe(100);
    expect(result.indexOfs).toBe(0);
    expect(result.splices).toBe(0);
    expect(result.slices).toBe(0);
  }
}, 60_000);

test("release cancellation scans the ordered queue once at flush", () => {
  const renderer = new RecordingRenderer();
  const host = new TestWidgetNode("column");
  const mount = widgetKernel(host).mount(renderer, "release-batch");
  const root = host._root;
  if (!root) throw new Error("mounted root missing");
  const ids = Array.from({ length: 200 }, () => new TestWidgetNode("row").id);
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
