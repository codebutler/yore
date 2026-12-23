import { required as requireFixture } from "../std/testing/required.ts";
// A canvas's surface attached during a host call is held by the time the
// call answers. A Wrench form's canvas mounts while its show() is parked in
// the host, and its first Paint is answered early into that call: the
// worker answered before CanvasKit had attached the surface, so the Painter
// found none ("this canvas is not drawn here" — the Analog Clock and Life
// fixtures, on their first frame).

import { expect, test } from "bun:test";
import { createTestVM, type TestVM } from "./test-vm.ts";
import { themePalette } from "../platform/theme-palette.ts";
import type { HostBindings } from "./bindings/dispatch.ts";

test("a host call that attached a canvas surface answers once the worker holds it", async () => {
  let vm!: TestVM;
  vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    methods: {
      "probe.attach": () =>
        String(
          requireFixture(vm.drawing, "worker-surface-vm.test.ts:20: expected vm.drawing").attach(
            { type: "drawing-command-stream", displayPaced: true },
            { width: 20, height: 10, density: 1 },
            { colorScheme: "light", palette: themePalette("light") },
            { picture() {}, committed() {}, idle() {} },
          ),
        ),
    },
  });
  try {
    await vm.interpret(`
import "gui/drawing" for Painter
var id = Num.fromString(Host.call("probe.attach", ""))
var p = Painter.fromMap_({"width": 20, "height": 10, "density": 1, "surface": id, "frame": 1})
p.clear()
System.print("drawn")
`);
    expect(vm.errors().map((e) => e.message)).toEqual([]);
    expect(vm.output()).toBe("drawn\n");
  } finally {
    await vm.dispose();
  }
}, 20_000);

test("a queued interpret cannot present another interpret's drawing frame", async () => {
  const parked = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<string>();
  const frames: number[] = [];
  const vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    methods: {
      "test.park": () => {
        parked.resolve(undefined);
        return release.promise;
      },
      "test.roundTrip": () => "",
    },
  });
  try {
    const drawing = requireFixture(vm.drawing, "expected worker drawing");
    const surface = drawing.attach(
      { type: "drawing-command-stream", displayPaced: true },
      { width: 20, height: 10, density: 1 },
      { colorScheme: "light", palette: themePalette("light") },
      { picture: (picture) => frames.push(picture.picture.length), committed() {}, idle() {} },
    );
    const painter = (frame: number) =>
      `Painter.fromMap_({"width":20,"height":10,"density":1,"surface":${String(surface)},"frame":${String(frame)}})`;
    expect(await vm.interpret(`import "gui/drawing" for Painter\n${painter(1)}.clear()`)).toBe(0);
    const earlier = vm.interpret('Host.call("test.park", "")');
    await parked.promise;
    const paint = vm.interpret(`var p = ${painter(2)}
p.clear()
Host.call("test.roundTrip", "")
p.clear()`);
    release.resolve("");
    expect(await Promise.all([earlier, paint])).toEqual([0, 0]);
    expect(vm.errors()).toEqual([]);
    expect(frames).toEqual([1, 2]);
  } finally {
    release.resolve("");
    await vm.dispose();
  }
}, 20_000);

test("a frame a parked call's early block drew is shown before the call waits again", async () => {
  // A dialog's chart, painted by a block while showDialog waits: its frame
  // used to stay unflushed until the call returned, which here it never
  // does until the frame is shown.
  let bindings: HostBindings | null = null;
  let block = 0;
  const shown = Promise.withResolvers<undefined>();
  const frames: number[] = [];
  const vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    hosts: { bindings: [], onBindings: (b) => void (bindings = b) },
    methods: {
      "probe.arm": (arg) => {
        block = JSON.parse(arg) as number;
        return "null";
      },
      "probe.park": () => {
        const host = requireFixture(bindings, "expected bindings");
        let fired = false;
        return host.park(
          shown.promise.then(() => "null"),
          () => {
            if (fired) return;
            fired = true;
            void host.fire(block, []);
          },
        );
      },
    },
  });
  try {
    const drawing = requireFixture(vm.drawing, "expected worker drawing");
    const surface = drawing.attach(
      { type: "drawing-command-stream", displayPaced: true },
      { width: 20, height: 10, density: 1 },
      { colorScheme: "light", palette: themePalette("light") },
      {
        picture: (picture) => {
          frames.push(picture.picture.length);
          shown.resolve(undefined);
        },
        committed() {},
        idle() {},
      },
    );
    const rc = await Promise.race([
      vm.interpret(`import "gui/drawing" for Painter
var id = Callbacks_.add(Fn.new {
  Painter.fromMap_({"width":20,"height":10,"density":1,"surface":${String(surface)},"frame":1}).clear()
}, null)
Host.callJSON("probe.arm", id)
Host.callJSON("probe.park", null)
System.print("after")
`),
      new Promise<string>((resolve) =>
        setTimeout(() => {
          resolve("hung");
        }, 5000),
      ),
    ]);
    expect(rc).toBe(0);
    expect(vm.errors()).toEqual([]);
    expect(frames).toEqual([1]);
    expect(vm.output()).toBe("after\n");
  } finally {
    shown.resolve(undefined);
    await vm.dispose();
  }
}, 20_000);

test("a Paint for a canvas let go meanwhile draws to nothing; another's canvas is still refused", async () => {
  // A Click handler takes an animated canvas out of its window and then
  // waits on the host: the page lets the surface go at once, with a Paint
  // already queued behind the handler, or half way through its own wait.
  const parked = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<string>();
  const frames: number[] = [];
  let letGo = () => {};
  const vm = await createTestVM({
    thread: "worker",
    stdlib: true,
    methods: {
      "test.park": () => {
        parked.resolve(undefined);
        return release.promise;
      },
      "test.letGo": () => {
        letGo();
        return "";
      },
    },
  });
  try {
    const drawing = requireFixture(vm.drawing, "expected worker drawing");
    const attach = () =>
      drawing.attach(
        { type: "drawing-command-stream", displayPaced: true },
        { width: 20, height: 10, density: 1 },
        { colorScheme: "light", palette: themePalette("light") },
        { picture: (picture) => frames.push(picture.picture.length), committed() {}, idle() {} },
      );
    const painter = (surface: number, frame: number) =>
      `Painter.fromMap_({"width":20,"height":10,"density":1,"surface":${String(surface)},"frame":${String(frame)}})`;
    const errors = () => vm.errors().map((e) => e.message);
    expect(await vm.interpret('import "gui/drawing" for Painter')).toBe(0);

    // Queued behind the handler. Text still has a size: a layout that steps
    // by it must not step by nothing.
    const queued = attach();
    const click = vm.interpret('Host.call("test.park", "")');
    await parked.promise;
    const paint = vm.interpret(`var a = ${painter(queued, 1)}
a.clear()
System.print(a.measureText("wide") > 0)`);
    drawing.detach(queued);
    release.resolve("");
    await Promise.all([click, paint]);
    expect(errors()).toEqual([]);
    expect(vm.output()).toBe("true\n");

    // Half way through the Paint.
    const painting = attach();
    letGo = () => {
      drawing.detach(painting);
    };
    await vm.interpret(`var b = ${painter(painting, 1)}
b.clear()
Host.call("test.letGo", "")
b.clear()`);
    expect(errors()).toEqual([]);

    // One a test run records is let go the same way.
    const recorded = requireFixture(drawing.record?.(), "expected recording");
    drawing.detach(recorded);
    await vm.interpret(`${painter(recorded, 1)}.clear()`);
    expect(errors()).toEqual([]);
    expect(frames).toEqual([]);

    // A canvas this program never held.
    await vm.interpret(`${painter(9999, 1)}.clear()`);
    expect(errors()[0]).toContain("this canvas is not drawn here");
  } finally {
    release.resolve("");
    await vm.dispose();
  }
}, 20_000);
