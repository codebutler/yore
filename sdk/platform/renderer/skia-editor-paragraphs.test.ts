import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { required } from "../../std/testing/required.ts";
import { SkiaEditorParagraphs } from "./skia-editor-paragraphs.ts";
import type { SkiaText } from "./skia-text.ts";
const noHitRange = () => {
  throw new Error("This synthetic paragraph does not model glyph ranges");
};
const noLineMetrics = () => {
  throw new Error("This synthetic paragraph does not model visual rows");
};

test("paragraph cache reshapes only edited blocks and draws only intersecting blocks", () => {
  const layout = new SkiaEditorParagraphs();
  const created: string[] = [],
    drawn: string[] = [],
    disposed: string[] = [];
  const create = (value: string): ReturnType<SkiaText["editingLayout"]> => {
    created.push(value);
    return {
      width: 100,
      height: value.split("\n").length * 20,
      getLineMetrics: noLineMetrics,
      hitRange: noHitRange,
      ranges: () => [],
      caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
      hit: () => 0,
      draw: () => {
        drawn.push(value);
      },
      dispose: () => {
        disposed.push(value);
      },
    };
  };
  const source = Array.from({ length: 400 }, (_, line) => `line ${String(line)}`).join("\n");
  layout.update(source, [], "theme", create);
  expect(created).toHaveLength(4);
  const original = [...created];
  created.length = 0;
  layout.update(source + "!", [], "theme", create);
  expect(created).toEqual([required(original[3], "expected last cached paragraph") + "!"]);
  expect(disposed).toEqual([original[3]]);
  layout.draw({} as Parameters<ReturnType<SkiaText["editingLayout"]>["draw"]>[0], 0, 0, 2600, 2800);
  expect(drawn).toEqual([original[1]]);
  layout.dispose();
  expect(disposed).toHaveLength(5);
  expect(() => layout.caret(0)).toThrow("disposed");
  expect(() => layout.ranges(0, 1)).toThrow("disposed");
  expect(() => {
    layout.update("again", [], "theme", create);
  }).toThrow("disposed");
  layout.dispose();
  expect(disposed).toHaveLength(5);
});

test("failed paragraph replacement keeps the previous layout and releases partial allocations", () => {
  const layout = new SkiaEditorParagraphs();
  const failure = { reason: "shape failed" };
  let disposed = 0;
  const create = (): ReturnType<SkiaText["editingLayout"]> => ({
    width: 20,
    height: 20,
    getLineMetrics: noLineMetrics,
    hitRange: noHitRange,
    ranges: () => [],
    caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
    hit: () => 0,
    draw: () => {},
    dispose: () => {
      disposed++;
    },
  });
  layout.update("original", [], "old", create);
  let calls = 0,
    caught: unknown;
  try {
    layout.update(
      Array.from({ length: 300 }, (_, i) => `line ${String(i)}`).join("\n"),
      [],
      "new",
      () => {
        // Preserve the deliberately non-Error failure identity asserted by this oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        if (++calls === 2) throw failure;
        return create();
      },
    );
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(disposed).toBe(1);
  expect(layout.height).toBe(20);
  expect(layout.caret(0)).toEqual({ left: 0, top: 0, width: 1, height: 20 });
  layout.dispose();
  expect(disposed).toBe(2);
});

test("viewport selection includes separators and queries only intersecting paragraph blocks", () => {
  const layout = new SkiaEditorParagraphs();
  const queried: string[] = [];
  const source = Array.from({ length: 400 }, (_, i) => `row ${String(i)}`).join("\n");
  layout.update(source, [], "plain", (value) => ({
    width: 100,
    height: value.split("\n").length * 20,
    caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
    getLineMetrics: noLineMetrics,
    hitRange: noHitRange,
    ranges: () => {
      queried.push(value);
      return [{ left: 0, top: 0, width: 10, height: 20 }];
    },
    hit: () => 0,
    draw: () => {},
    dispose: () => {},
  }));
  const viewport = layout.viewportRange(2700, 2800);
  expect(source.slice(viewport.from, viewport.to).split("\n")).toHaveLength(129);
  expect(source.slice(viewport.from, viewport.from + 7)).toBe("row 128");
  expect(source[viewport.to - 1]).toBe("\n");
  expect(layout.ranges(viewport.from, viewport.to)).toEqual([
    { left: 0, top: 2560, width: 10, height: 20 },
  ]);
  expect(queried).toHaveLength(1);
  expect(layout.viewportRange(-10, 10).from).toBe(0);
  expect(layout.viewportRange(7900, 8100).to).toBe(source.length);
  layout.dispose();
  expect(() => layout.viewportRange(0, 10)).toThrow("disposed");
});

test("fixed-strut layout measures only requested blocks and keeps exact vertical offsets", () => {
  const layout = new SkiaEditorParagraphs();
  const created: string[] = [],
    disposed: string[] = [];
  const source = Array.from({ length: 10000 }, (_, i) => `line ${String(i)}`).join("\n");
  const create = (value: string): ReturnType<SkiaText["editingLayout"]> => {
    created.push(value);
    return {
      width: value.length,
      height: value.split("\n").length * 19.59375,
      caret: () => ({ left: 3, top: 0, width: 1, height: 19.59375 }),
      getLineMetrics: noLineMetrics,
      hitRange: noHitRange,
      ranges: () => [],
      hit: () => 0,
      draw: () => {},
      dispose: () => {
        disposed.push(value);
      },
    };
  };
  layout.update(source, [], "fixed", create, true, true);
  expect(created).toEqual([""]);
  expect(layout.height).toBe(10000 * 19.59375);
  expect(layout.row(source.indexOf("line 9999"))).toEqual({
    top: 9999 * 19.59375,
    height: 19.59375,
  });
  expect(created).toHaveLength(1);
  layout.prepare(0, 300);
  expect(created).toHaveLength(2);
  expect(created[1].split("\n")).toHaveLength(128);
  const nearEnd = source.indexOf("line 9984");
  expect(layout.caret(nearEnd).top).toBe(9984 * 19.59375);
  expect(created).toHaveLength(3);
  layout.update(source + "!", [], "fixed", create, true, true);
  expect(disposed).toEqual([created[2]]);
  layout.caret(nearEnd);
  expect(created).toHaveLength(4);
  layout.dispose();
  expect(disposed).toHaveLength(4);
});

test("failed deferred shaping preserves failure identity and permits an exact retry", () => {
  const layout = new SkiaEditorParagraphs();
  const failure = { shape: "failed" };
  let failed = false,
    disposed = 0;
  layout.update(
    "content",
    [],
    "fixed",
    (value) => {
      if (value && !failed) {
        failed = true;
        // Preserve the deliberately non-Error failure identity asserted by this oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      }
      return {
        width: 20,
        height: 20,
        caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
        getLineMetrics: noLineMetrics,
        hitRange: noHitRange,
        ranges: () => [],
        hit: () => 0,
        draw: () => {},
        dispose: () => {
          disposed++;
        },
      };
    },
    true,
    true,
  );
  let caught: unknown;
  try {
    layout.caret(0);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(layout.height).toBe(20);
  expect(layout.caret(0).height).toBe(20);
  layout.dispose();
  expect(disposed).toBe(2);
});

test("lazy paragraph disposal retires every owner and preserves even undefined failure", () => {
  const layout = new SkiaEditorParagraphs();
  const disposed: string[] = [];
  layout.update(
    "content",
    [],
    "fixed",
    (value) => ({
      width: 20,
      height: 20,
      caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
      getLineMetrics: noLineMetrics,
      hitRange: noHitRange,
      ranges: () => [],
      hit: () => 0,
      draw: () => {},
      dispose: () => {
        disposed.push(value);
        // Preserve the deliberately non-Error failure identity asserted by this oracle.
        // oxlint-disable-next-line typescript/only-throw-error
        if (!value) throw undefined;
      },
    }),
    true,
    true,
  );
  layout.caret(0);
  let caught = false;
  try {
    layout.dispose();
  } catch (error) {
    caught = true;
    expect(error).toBeUndefined();
  }
  expect(caught).toBe(true);
  expect(disposed).toEqual(["", "content"]);
  layout.dispose();
  expect(disposed).toHaveLength(2);
  expect(() => layout.prepare(0, 20)).toThrow("disposed");
});

test("wrapped estimates preserve the viewport and hit position when repeated blocks above resolve", () => {
  const layout = new SkiaEditorParagraphs();
  const block = Array.from({ length: 128 }, () => "abcdefgh").join("\n");
  const source = `${block}\n${block}\n${block}`;
  const created: string[] = [],
    disposed: string[] = [];
  const create = (value: string): ReturnType<SkiaText["editingLayout"]> => {
    created.push(value);
    return {
      width: 40,
      height: value ? value.split("\n").length * 40 : 20,
      caret: (offset) => ({
        left: (offset % 9) * 5,
        top: Math.floor(offset / 9) * 40,
        width: 1,
        height: 20,
      }),
      hit: (_x, y) => Math.floor(y / 40) * 9,
      getLineMetrics: noLineMetrics,
      hitRange: noHitRange,
      ranges: () => [],
      draw: () => {},
      dispose: () => {
        disposed.push(value);
      },
    };
  };
  layout.update(source, [], "wrapped", create, true, "wrapped");
  expect(layout.height).toBe(384 * 20);
  expect(layout.heightEstimated).toBe(true);
  expect(created).toEqual([""]);
  // Hit the second visual row of the third estimated block. Measuring its
  // shared shape also expands both preceding blocks, without moving the hit
  // to the beginning of this block.
  expect(layout.hit(0, 256 * 20 + 45)).toBe(2 * (block.length + 1) + 9);
  expect(layout.height).toBe(384 * 40);
  expect(layout.heightEstimated).toBe(false);
  expect(created).toHaveLength(2);
  layout.dispose();
  expect(disposed).toEqual(created);

  const anchored = new SkiaEditorParagraphs();
  anchored.update(source, [], "wrapped", create, true, "wrapped");
  const top = anchored.prepare(256 * 20 + 45, 256 * 20 + 245);
  expect(top).toBe(256 * 40 + 45);
  expect(anchored.hit(0, top)).toBe(2 * (block.length + 1) + 9);
  expect(anchored.prepare(top, top + 200)).toBe(top);
  anchored.dispose();
});

test("visiting a large wrapped document bounds native owners without discarding measured extents", () => {
  const layout = new SkiaEditorParagraphs();
  const source = Array.from({ length: 10000 }, (_, i) => `line ${String(i)}`).join("\n");
  let live = 0,
    created = 0;
  const create = (value: string): ReturnType<SkiaText["editingLayout"]> => {
    live++;
    created++;
    return {
      width: value ? 200 : 0,
      height: value ? value.split("\n").length * 40 : 20,
      caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
      hit: () => 0,
      getLineMetrics: noLineMetrics,
      hitRange: noHitRange,
      ranges: () => [],
      draw: () => {},
      dispose: () => {
        live--;
      },
    };
  };
  try {
    layout.update(source, [], "wrapped", create, true, "wrapped");
    for (let line = 0; line < 10000; line += 128) {
      expect(layout.caret(source.indexOf(`line ${String(line)}\n`)).top).toBe(line * 40);
      expect(live).toBeLessThanOrEqual(16);
    }
    expect(layout.heightEstimated).toBe(false);
    expect(layout.height).toBe(400000);
    expect(layout.width).toBe(200);
    const measured = created;
    layout.caret(0);
    expect(created).toBe(measured + 1);
    expect(layout.height).toBe(400000);
    // Rebuild an unchanged snapshot after eviction. The measured metrics are
    // still exact even though most native paragraph owners have been retired.
    layout.update(source, [], "wrapped", create, true, "wrapped");
    expect(layout.heightEstimated).toBe(false);
    expect(layout.height).toBe(400000);
    expect(layout.width).toBe(200);
    expect(live).toBeLessThanOrEqual(16);
    expect(layout.caret(source.indexOf("line 9984\n")).top).toBe(9984 * 40);
  } finally {
    layout.dispose();
  }
  expect(live).toBe(0);
});

test("eviction preserves disposal failure identity and does not retry the retired owner", () => {
  const layout = new SkiaEditorParagraphs();
  const source = Array.from({ length: 2304 }, (_, i) => `row ${String(i)}`).join("\n");
  const failure = { retirement: "failed" };
  let live = 0,
    emptyDisposals = 0;
  layout.update(
    source,
    [],
    "fixed",
    (value) => {
      live++;
      return {
        width: 100,
        height: value.split("\n").length * 20,
        caret: () => ({ left: 0, top: 0, width: 1, height: 20 }),
        hit: () => 0,
        getLineMetrics: noLineMetrics,
        hitRange: noHitRange,
        ranges: () => [],
        draw: () => {},
        dispose: () => {
          live--;
          if (!value) {
            emptyDisposals++;
            // Preserve the deliberately non-Error failure identity asserted by this oracle.
            // oxlint-disable-next-line typescript/only-throw-error
            throw failure;
          }
        },
      };
    },
    true,
    true,
  );
  let caught: unknown;
  try {
    for (let line = 0; line < 2048; line += 128)
      layout.caret(source.indexOf(`row ${String(line)}\n`));
  } catch (error) {
    caught = error;
  }
  expect(caught).toBe(failure);
  expect(live).toBe(16);
  expect(emptyDisposals).toBe(1);
  expect(layout.caret(source.indexOf("row 1920\n")).top).toBe(1920 * 20);
  layout.dispose();
  expect(live).toBe(0);
  expect(emptyDisposals).toBe(1);
});

function pendingShape() {
  let resolve!: (shape: ReturnType<SkiaText["editingLayout"]>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<ReturnType<SkiaText["editingLayout"]>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function asyncFixtureShape(height = 20, dispose = () => {}): ReturnType<SkiaText["editingLayout"]> {
  return {
    width: 100,
    height,
    getLineMetrics: noLineMetrics,
    hitRange: noHitRange,
    ranges: () => [],
    caret: () => ({ left: 12, top: 0, width: 1, height: 20 }),
    hit: () => 0,
    draw: () => {},
    dispose,
  };
}

test("async viewport preparation coalesces shapes and publishes measured wrapped height", async () => {
  const layout = new SkiaEditorParagraphs();
  const pending = pendingShape();
  let calls = 0;
  let retired = 0;
  layout.update(
    "long line",
    [],
    "style",
    () => asyncFixtureShape(),
    true,
    "wrapped",
    async () => {
      calls++;
      return pending.promise;
    },
  );
  const first = layout.prepareAsync(0, 100, [0]);
  const second = layout.prepareAsync(0, 100, [0]);
  expect(calls).toBe(1);
  expect(layout.heightEstimated).toBe(true);
  pending.resolve(
    asyncFixtureShape(80, () => {
      retired++;
    }),
  );
  expect(await first).toBe(0);
  expect(await second).toBe(0);
  expect(layout.height).toBe(80);
  expect(layout.heightEstimated).toBe(false);
  expect(layout.caret(0).left).toBe(12);
  await layout.settled();
  layout.dispose();
  expect(retired).toBe(1);
});

test("replacement cancels a generation and disposes its late result without publishing", async () => {
  const layout = new SkiaEditorParagraphs();
  const old = pendingShape(),
    next = pendingShape();
  let signal!: AbortSignal;
  let retired = 0;
  layout.update(
    "old",
    [],
    "style",
    () => asyncFixtureShape(),
    true,
    "wrapped",
    async (_value, _ranges, abort) => {
      signal = abort;
      return old.promise;
    },
  );
  const first = layout.prepareAsync(0, 100);
  layout.update(
    "new",
    [],
    "style",
    () => asyncFixtureShape(),
    true,
    "wrapped",
    () => next.promise,
  );
  expect(signal.aborted).toBe(true);
  const second = layout.prepareAsync(0, 100);
  old.resolve(
    asyncFixtureShape(900, () => {
      retired++;
    }),
  );
  expect(await first).toBeNull();
  expect(layout.height).toBe(20);
  next.resolve(asyncFixtureShape(60));
  expect(await second).toBe(0);
  expect(layout.height).toBe(60);
  expect(retired).toBe(1);
  layout.dispose();
  await layout.settled();
});

test("disposal waits for admitted jobs and preserves late cleanup failure identity", async () => {
  const layout = new SkiaEditorParagraphs();
  const pending = pendingShape();
  const failure = { release: "failed" };
  layout.update(
    "old",
    [],
    "style",
    () => asyncFixtureShape(),
    true,
    true,
    () => pending.promise,
  );
  const work = layout.prepareAsync(0, 100);
  layout.dispose();
  let done = false;
  const retirement = layout.settled().finally(() => {
    done = true;
  });
  await Promise.resolve();
  expect(done).toBe(false);
  pending.resolve(
    asyncFixtureShape(20, () => {
      // Preserve the deliberately non-Error failure identity asserted by this oracle.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    }),
  );
  expect(await work.catch((error: unknown) => error)).toBe(failure);
  expect(await retirement.catch((error: unknown) => error)).toBe(failure);
  expect(done).toBe(true);
});

test("native queued cancellation is expected retirement but unrelated failures remain exact", async () => {
  for (const cancelled of [true, false]) {
    const layout = new SkiaEditorParagraphs();
    const pending = pendingShape();
    let signal!: AbortSignal;
    layout.update(
      "old",
      [],
      "style",
      () => asyncFixtureShape(),
      true,
      true,
      async (_value, _ranges, abort) => {
        signal = abort;
        return pending.promise;
      },
    );
    const work = layout.prepareAsync(0, 100);
    layout.dispose();
    pending.reject(cancelled ? signal.reason : undefined);
    if (cancelled) {
      expect(await work).toBeNull();
      await layout.settled();
    } else {
      let rejected = false;
      await work.catch((error: unknown) => {
        rejected = true;
        expect(error).toBeUndefined();
      });
      expect(rejected).toBe(true);
      {
        expect(layout.settled()).rejects.toBeUndefined();
        await Promise.resolve();
      }
    }
  }
});

test("synchronous geometry wins a race without leaking the late async owner", async () => {
  const layout = new SkiaEditorParagraphs();
  const pending = pendingShape();
  let lateRetired = 0,
    publishedRetired = 0;
  layout.update(
    "text",
    [],
    "style",
    (value) =>
      asyncFixtureShape(20, () => {
        if (value) publishedRetired++;
      }),
    true,
    true,
    () => pending.promise,
  );
  const work = layout.prepareAsync(0, 100);
  expect(layout.caret(0).left).toBe(12);
  pending.resolve(
    asyncFixtureShape(20, () => {
      lateRetired++;
    }),
  );
  expect(await work).toBe(0);
  expect(lateRetired).toBe(1);
  expect(publishedRetired).toBe(0);
  layout.dispose();
  await layout.settled();
  expect(publishedRetired).toBe(1);
});

test("async wrapped preparation preserves a block-local viewport through earlier height changes", async () => {
  const layout = new SkiaEditorParagraphs();
  const source = Array.from({ length: 300 }, (_, i) => `line ${String(i)}`).join("\n");
  layout.update(
    source,
    [],
    "style",
    () => asyncFixtureShape(),
    true,
    "wrapped",
    (value) => fixturePromise(() => asyncFixtureShape(value.split("\n").length * 40)),
  );
  const top = 128 * 20 + 7;
  expect(await layout.prepareAsync(top, top + 50, [0])).toBe(128 * 40 + 7);
  layout.dispose();
  await layout.settled();
});

test("unsplit async paragraphs defer eager shaping and replace estimated extents", async () => {
  const layout = new SkiaEditorParagraphs();
  const created: string[] = [];
  const source = "aligned ".repeat(3000) + "\nsecond line";
  layout.update(
    source,
    [],
    "center",
    (value) => {
      created.push(value);
      return asyncFixtureShape();
    },
    false,
    false,
    (value) => {
      return fixturePromise(() => {
        expect(value).toBe(source);
        return asyncFixtureShape(80);
      });
    },
  );
  expect(created).toEqual([""]);
  expect(layout.heightEstimated).toBe(true);
  expect(layout.requiresAsync(0, 100, [0])).toBe(true);
  expect(layout.nextUnmeasuredOffset).toBe(0);
  expect(await layout.prepareAsync(0, 100)).toBe(0);
  expect(layout.height).toBe(80);
  expect(layout.heightEstimated).toBe(false);
  expect(layout.requiresAsync(0, 100, [0])).toBe(false);
  layout.dispose();
  await layout.settled();
});

test("prepared carets survive native owner eviction without repeated background shaping", async () => {
  const layout = new SkiaEditorParagraphs();
  const pieces = Array.from(
    { length: 20 },
    (_, block) => `block ${String(block)}: ${"x".repeat(17000)}`,
  );
  const source = pieces.join("\n");
  const offsets: number[] = [];
  let offset = 0,
    live = 0,
    peak = 0,
    background = 0;
  for (const piece of pieces) {
    offsets.push(offset);
    offset += piece.length + 1;
  }
  const shape = (value: string) => {
    live++;
    peak = Math.max(peak, live);
    return {
      ...asyncFixtureShape(value.split("\n").length * 20, () => {
        live--;
      }),
      caret: (_offset: number, association = 0) => ({
        left: association < 0 ? 24 : 12,
        top: 0,
        width: 1,
        height: 20,
      }),
    };
  };
  layout.update(source, [], "style", shape, true, true, (value) => {
    return fixturePromise(() => {
      background++;
      return shape(value);
    });
  });
  expect(layout.requiresAsync(0, 100, offsets)).toBe(true);
  await layout.prepareAsync(0, 100, offsets);
  const before = background;
  expect(layout.requiresAsync(0, 100, offsets)).toBe(false);
  layout.deferMissing = true;
  layout.prepare(0, 100, offsets);
  for (const [index, at] of offsets.entries()) {
    expect(layout.caret(at)).toEqual({ left: 12, top: index * 20, width: 1, height: 20 });
    expect(layout.caret(at, -1)).toEqual({ left: 24, top: index * 20, width: 1, height: 20 });
    expect(layout.caret(at, 1)).toEqual(layout.caret(at));
  }
  await layout.prepareAsync(0, 100, offsets);
  expect(background).toBe(before);
  expect(live).toBeLessThanOrEqual(16);
  // Allocation precedes retirement of the least-recent owner, as in the
  // existing synchronous cache; retained ownership remains sixteen.
  expect(peak).toBeLessThanOrEqual(17);
  layout.dispose();
  await layout.settled();
  expect(live).toBe(0);
});

test("dense ordinary lines stay synchronous despite a large 128-line group", () => {
  const layout = new SkiaEditorParagraphs();
  const source = Array.from({ length: 128 }, () => "x".repeat(200)).join("\n");
  layout.update(
    source,
    [],
    "style",
    (value) => asyncFixtureShape(value.split("\n").length * 20),
    true,
    true,
    () => {
      return fixturePromise(() => {
        throw new Error("ordinary lines reached worker");
      });
    },
  );
  expect(layout.requiresAsync(0, 100, [0])).toBe(false);
  layout.prepare(0, 100, [0]);
  layout.dispose();
});
