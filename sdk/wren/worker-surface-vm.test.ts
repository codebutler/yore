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
