import { expect, test } from "bun:test";
import type { BoundPreview } from "../../sdk/wren/runtime/design-preview.ts";
import { formAppProject, type ProjectDoc } from "../../sdk/wren/runtime/project-model.ts";
import { createLivePreview, samePreview, type LivePreviewOptions } from "./live-preview.ts";

type Values = BoundPreview["values"];
const values = (text: string): Values => new Map([["c1", { text }]]);

/** A manual clock: `fire()` runs the pending debounce timer. */
function clock() {
  let next = 1;
  const pending = new Map<number, () => void>();
  return {
    set: (fn: () => void, _ms: number) => {
      const id = next++;
      pending.set(id, fn);
      return id;
    },
    clear: (id: unknown) => void pending.delete(id as number),
    count: () => pending.size,
    fire() {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
  };
}

interface Call {
  project: ProjectDoc;
  form: string;
  signal: AbortSignal | undefined;
  resolve: (p: BoundPreview) => void;
  reject: (e: unknown) => void;
}

function setup(over: Partial<LivePreviewOptions> = {}) {
  const timers = clock();
  const calls: Call[] = [];
  const got: Values[] = [];
  const errors: string[] = [];
  const project = formAppProject();
  const preview = createLivePreview({
    project: () => project,
    form: () => "Form1",
    onValues: (v) => got.push(v),
    onError: (m) => errors.push(m),
    preview: (p, form, opts) =>
      new Promise<BoundPreview>((resolve, reject) => {
        calls.push({ project: p, form, signal: opts?.signal, resolve, reject });
      }),
    timers,
    ...over,
  });
  return { preview, timers, calls, got, errors, project };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

test("three requests inside the debounce boot once", async () => {
  const s = setup();
  s.preview.request();
  s.preview.request();
  s.preview.request();
  expect(s.calls).toHaveLength(0);
  expect(s.timers.count()).toBe(1);
  s.timers.fire();
  expect(s.calls).toHaveLength(1);
  expect(s.calls[0]!.form).toBe("Form1");
  s.calls[0]!.resolve({ values: values("a") });
  await flush();
  expect(s.got).toHaveLength(1);
  expect(s.preview.values().get("c1")).toEqual({ text: "a" });
});

test("a newer request supersedes an older one still in flight; the older result is dropped", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.timers.fire();
  expect(s.calls).toHaveLength(2);
  expect(s.calls[0]!.signal!.aborted).toBe(true);
  expect(s.calls[1]!.signal!.aborted).toBe(false);
  // The newer one lands first, then the older one limps in late.
  s.calls[1]!.resolve({ values: values("new") });
  await flush();
  s.calls[0]!.resolve({ values: values("old") });
  await flush();
  expect(s.got).toHaveLength(1);
  expect(s.preview.values().get("c1")).toEqual({ text: "new" });
});

test("an aborted older preview that rejects is swallowed", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.timers.fire();
  s.calls[0]!.reject(new Error("the preview was cancelled"));
  s.calls[1]!.resolve({ values: values("n") });
  await flush();
  expect(s.errors).toEqual([]);
  expect(s.preview.values().get("c1")).toEqual({ text: "n" });
});

test("an error keeps the last good values and reports a distinct message once", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0]!.resolve({ values: values("good") });
  await flush();
  for (const message of ["boom", "boom", "bang"]) {
    s.preview.request();
    s.timers.fire();
    s.calls.at(-1)!.resolve({ values: new Map(), error: message });
    await flush();
  }
  expect(s.errors).toEqual(["boom", "bang"]);
  expect(s.preview.values().get("c1")).toEqual({ text: "good" });
  expect(s.got).toHaveLength(1);
});

test("an error that comes back after a success is reported again", async () => {
  const s = setup();
  const run = async (p: BoundPreview) => {
    s.preview.request();
    s.timers.fire();
    s.calls.at(-1)!.resolve(p);
    await flush();
  };
  await run({ values: new Map(), error: "boom" });
  await run({ values: values("ok") });
  await run({ values: new Map(), error: "boom" });
  expect(s.errors).toEqual(["boom", "boom"]);
});

test("a preview that throws unexpectedly is an error, not a crash", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0]!.reject(new Error("worker spawn failed"));
  await flush();
  expect(s.errors).toEqual(["worker spawn failed"]);
});

test("no form: nothing boots, and a pending request is dropped", () => {
  let form: string | null = "Form1";
  const s = setup({ form: () => form });
  s.preview.request();
  form = null;
  s.timers.fire();
  expect(s.calls).toHaveLength(0);
});

test("cancel() ends the pending request and the one in flight but keeps the values", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.calls[0]!.resolve({ values: values("kept") });
  await flush();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.preview.cancel();
  expect(s.calls[1]!.signal!.aborted).toBe(true);
  expect(s.timers.count()).toBe(0);
  s.calls[1]!.resolve({ values: values("late") });
  await flush();
  expect(s.preview.values().get("c1")).toEqual({ text: "kept" });
});

test("dispose() aborts an in-flight preview and silences everything after", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.dispose();
  expect(s.calls[0]!.signal!.aborted).toBe(true);
  s.calls[0]!.resolve({ values: values("late") });
  await flush();
  expect(s.got).toHaveLength(0);
  s.preview.request();
  expect(s.timers.count()).toBe(0);
});

test("the options getter supplies the file and libraries to each preview", async () => {
  const libraries = new Map([["/a.wrench", "x"]]);
  let seen: { file?: string; libraries?: ReadonlyMap<string, string> } | undefined;
  const s = setup({
    options: () => ({ file: "/p.wrench", libraries }),
    preview: async (_p, _f, opts) => {
      seen = opts;
      return { values: new Map() };
    },
  });
  s.preview.request();
  s.timers.fire();
  await flush();
  expect(seen?.file).toBe("/p.wrench");
  expect(seen?.libraries).toBe(libraries);
});

test("stale() is set by a request, kept by cancel(), and cleared when a result lands", async () => {
  const s = setup();
  expect(s.preview.stale()).toBe(false);
  s.preview.request();
  expect(s.preview.stale()).toBe(true);
  s.timers.fire();
  s.preview.cancel();
  expect(s.preview.stale()).toBe(true);
  s.calls[0]!.resolve({ values: values("dropped") });
  await flush();
  expect(s.preview.stale()).toBe(true);
  s.preview.request();
  s.timers.fire();
  s.calls[1]!.resolve({ values: new Map(), error: "boom" });
  await flush();
  expect(s.preview.stale()).toBe(false);
});

test("a result that lands while a newer request waits in its debounce leaves stale() set", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.calls[0]!.resolve({ values: values("first") });
  await flush();
  expect(s.preview.stale()).toBe(true);
  s.preview.cancel();
  expect(s.preview.stale()).toBe(true);
});

test("a rejection that lands while a newer request waits leaves stale() set; one with none waiting clears it", async () => {
  const s = setup();
  s.preview.request();
  s.timers.fire();
  s.preview.request();
  s.calls[0]!.reject(new Error("worker spawn failed"));
  await flush();
  expect(s.errors).toEqual(["worker spawn failed"]);
  expect(s.preview.stale()).toBe(true);
  // The waiting request boots; its own rejection settles it.
  s.timers.fire();
  s.calls[1]!.reject(new Error("worker spawn failed again"));
  await flush();
  expect(s.preview.stale()).toBe(false);
});

test("samePreview compares values structurally, not by identity", () => {
  expect(samePreview(values("a"), values("a"))).toBe(true);
  expect(samePreview(values("a"), values("b"))).toBe(false);
  expect(samePreview(values("a"), new Map())).toBe(false);
  expect(samePreview(values("a"), new Map([["c1", { text: "a", checked: true }]]))).toBe(false);
  expect(samePreview(values("a"), new Map([["c2", { text: "a" }]]))).toBe(false);
});
