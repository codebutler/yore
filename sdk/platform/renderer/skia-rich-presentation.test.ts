import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { parseRichHtml } from "./rich-text-html.ts";
import { wordProcessorPolicy } from "./rich-text-policy.ts";
import { SkiaRichPresentation } from "./skia-rich-presentation.ts";
import type { RichTextTreePresentation } from "./rich-text-contract.ts";

const root = parseRichHtml(
  "<p>abc</p>",
  wordProcessorPolicy(() => false),
).root;
function presentation(revision: number): RichTextTreePresentation {
  return {
    root,
    revision,
    selection: {
      anchor: { path: [0, 0], offset: 0 },
      focus: { path: [0, 0], offset: 2 },
    },
  };
}
function shape() {
  let releases = 0;
  return {
    get releases() {
      return releases;
    },
    width: 100,
    height: 20,
    treeCaret: () => ({ left: 20, top: 0, right: 21, bottom: 20, width: 1, height: 20 }),
    treeRanges: () => [],
    treeHit: () => ({ path: [0, 0], offset: 2 }),
    treeVertical: (point: RichTextTreePresentation["selection"]["focus"]) => ({
      point,
      x: 0,
      affinity: 1 as const,
    }),
    treeBoundary: (point: RichTextTreePresentation["selection"]["focus"]) => ({
      point,
      affinity: 1 as const,
    }),
    draw: () => {},
    dispose: () => {
      releases++;
    },
  };
}

test("native rich geometry commits with its revision and superseded abort cannot clear its replacement", async () => {
  const first = shape(),
    second = shape();
  const layouts = [first, second];
  const host = new SkiaRichPresentation(() =>
    fixturePromise(() =>
      requireFixture(
        layouts.shift(),
        "skia-rich-presentation.test.ts:52: expected layouts.shift()",
      ),
    ),
  );
  const old = new AbortController(),
    next = new AbortController();
  const install = await host.prepare(presentation(1), old.signal);
  expect(host.view).toBeNull();
  install();
  const replace = await host.prepare(presentation(2), next.signal);
  expect(host.view?.revision).toBe(1);
  replace();
  old.abort(new Error("superseded"));
  expect(first.releases).toBe(1);
  expect(host.view?.revision).toBe(2);
  expect(host.view?.layout).toBe(second);
  const retirement = host.dispose();
  expect(host.dispose()).toBe(retirement);
  await retirement;
  expect(second.releases).toBe(1);
  expect(() => host.view).toThrow("retired");
});

test("native rich disposal waits for late shapes and prevents their prepared commit", async () => {
  const late = shape();
  let resolve!: (value: typeof late) => void;
  const host = new SkiaRichPresentation(
    () =>
      new Promise((ready) => {
        resolve = ready;
      }),
  );
  const pending = host.prepare(presentation(1), new AbortController().signal);
  await Promise.resolve();
  let disposed = false;
  const retirement = host.dispose().then(() => {
    disposed = true;
  });
  await Promise.resolve();
  expect(disposed).toBe(false);
  resolve(late);
  let original: unknown;
  try {
    await pending;
  } catch (error) {
    original = error;
  }
  expect(original).toBeInstanceOf(Error);
  await retirement;
  expect(late.releases).toBe(1);
  {
    expect(host.prepare(presentation(2), new AbortController().signal)).rejects.toBe(original);
    await Promise.resolve();
  }
});

test("invalid rich geometry preserves the old view and retains validation and retirement failures", async () => {
  const first = shape(),
    invalid = shape();
  const failure = { validation: "tree selection mismatch" };
  const cleanup = { release: "shape retirement failed" };
  invalid.treeCaret = () => {
    // Preserve the deliberately non-Error failure identity asserted by this oracle.
    // oxlint-disable-next-line typescript/only-throw-error
    throw failure;
  };
  invalid.dispose = () => {
    // Preserve the deliberately non-Error failure identity asserted by this oracle.
    // oxlint-disable-next-line typescript/only-throw-error
    throw cleanup;
  };
  const layouts = [first, invalid];
  const host = new SkiaRichPresentation(() =>
    fixturePromise(() =>
      requireFixture(
        layouts.shift(),
        "skia-rich-presentation.test.ts:114: expected layouts.shift()",
      ),
    ),
  );
  (await host.prepare(presentation(1), new AbortController().signal))();
  let rejected: unknown;
  try {
    await host.prepare(presentation(2), new AbortController().signal);
  } catch (error) {
    rejected = error;
  }
  expect(rejected).toBeInstanceOf(AggregateError);
  expect((rejected as AggregateError).errors).toEqual([failure, cleanup]);
  expect(first.releases).toBe(0);
  // A failed release cannot be hidden behind successful geometry reads.
  expect(() => host.view).toThrow();
  {
    expect(host.dispose()).rejects.toBe(cleanup);
    await Promise.resolve();
  }
  expect(first.releases).toBe(1);
});

test("rich preparation captures selection and rejects cancelled or stale publication", async () => {
  const owned = [shape(), shape(), shape()];
  const remaining = [...owned];
  const host = new SkiaRichPresentation(() =>
    fixturePromise(() =>
      requireFixture(
        remaining.shift(),
        "skia-rich-presentation.test.ts:134: expected remaining.shift()",
      ),
    ),
  );
  const value = presentation(1);
  const cancelled = new AbortController();
  const abortReason = { reason: "closed owner" };
  const first = await host.prepare(value, cancelled.signal);
  cancelled.abort(abortReason);
  try {
    first();
    throw new Error("unexpected publication");
  } catch (error) {
    expect(error).toBe(abortReason);
  }
  const old = await host.prepare(value, new AbortController().signal);
  const current = presentation(2);
  const install = await host.prepare(current, new AbortController().signal);
  (current.selection.focus.path as number[])[0] = 99;
  install();
  expect(host.view?.selection.focus.path).toEqual([0, 0]);
  expect(() => {
    old();
  }).toThrow("stale revision");
  expect(() => {
    install();
  }).toThrow("already committed");
  await host.dispose();
  expect(owned.map((layout) => layout.releases)).toEqual([1, 1, 1]);
});

test("reentrant native shaping and release observe the same awaited disposal", async () => {
  const late = shape();
  let release!: (value: typeof late) => void;
  let retirement!: Promise<void>;
  let reentrant!: Promise<void>;
  let finished = false;
  const host = new SkiaRichPresentation(() => {
    retirement = host.dispose();
    void retirement.then(() => {
      finished = true;
    });
    return new Promise((resolve) => {
      release = resolve;
    });
  });
  const destroy = late.dispose;
  late.dispose = () => {
    reentrant = host.dispose();
    destroy();
  };
  const pending = host.prepare(presentation(1), new AbortController().signal);
  await Promise.resolve();
  expect(finished).toBe(false);
  release(late);
  {
    expect(pending).rejects.toThrow("retired");
    await Promise.resolve();
  }
  await retirement;
  expect(reentrant).toBe(retirement);
  expect(late.releases).toBe(1);
});

test("a leased layout outlives its replacement and the presentation, then is disposed once", async () => {
  const first = shape(),
    second = shape();
  const layouts = [first, second];
  const host = new SkiaRichPresentation(() =>
    fixturePromise(() =>
      requireFixture(
        layouts.shift(),
        "skia-rich-presentation.test.ts:192: expected layouts.shift()",
      ),
    ),
  );
  const old = new AbortController(),
    next = new AbortController();
  (await host.prepare(presentation(1), old.signal))();
  const lease = requireFixture(
    host.lease(),
    "skia-rich-presentation.test.ts:196: expected host.lease()",
  );
  const again = requireFixture(
    host.lease(),
    "skia-rich-presentation.test.ts:197: expected host.lease()",
  );
  expect(lease.view.layout).toBe(first);
  (await host.prepare(presentation(2), next.signal))();
  old.abort(new Error("superseded"));
  // Superseded but leased: still drawable.
  expect(first.releases).toBe(0);
  lease.release();
  lease.release();
  expect(first.releases).toBe(0);
  const held = requireFixture(
    host.lease(),
    "skia-rich-presentation.test.ts:206: expected host.lease()",
  );
  await host.dispose();
  expect(second.releases).toBe(0);
  again.release();
  expect(first.releases).toBe(1);
  held.release();
  expect(second.releases).toBe(1);
});

test("an unleased presentation has nothing to lease", () => {
  expect(new SkiaRichPresentation(() => fixturePromise(() => shape())).lease()).toBeNull();
});
