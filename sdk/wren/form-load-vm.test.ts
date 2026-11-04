// A Form's Load is an awaited event (EventDesc.awaited): show() and
// showDialog() wait for a Wren Load block to finish — one that waits in a
// host call itself included — before the window appears, without the
// parked show() call waiting for itself; a Load block that fails leaves the
// form unshown and fails the show.

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { installDesktopEnvironment } from "../system/environment/internal/ui-environment.ts";

const desk = recordingEnvironment();
const release = installDesktopEnvironment(desk.environment);
afterAll(release);
afterEach(() => void (desk.windows.presented.length = 0));

const THREADS = ["main", "worker"] as const;

describe("Form waits for its Load", () => {
  for (const thread of THREADS)
    test(`show() runs an async Load to its end before the form appears (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
import "std/time" for Time
var form = Form.new().title("Loaded")
form.onLoad {|e|
  System.print("load begins")
  Time.sleep(20)
  System.print("load ends")
}
form.show()
System.print("shown")
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("load begins\nload ends\nshown\n");
        expect(desk.windows.presented.map((p) => p.window.getTitle())).toEqual(["Loaded"]);
      } finally {
        vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`a Load that fails leaves the form unshown and fails show() (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
var form = Form.new()
form.onLoad {|e| Fiber.abort("no file") }
var showing = Fiber.new { form.show() }
showing.try()
System.print(showing.error)
`);
        expect(rc).toBe(0);
        expect(vm.output()).toContain("Load failed");
        // The block's own failure is reported as its error.
        expect(vm.errors().some((e) => e.type === 1 && e.message === "no file")).toBe(true);
        expect(desk.windows.presented).toHaveLength(0);
      } finally {
        vm.dispose();
      }
    });

  for (const thread of THREADS)
    test(`showDialog() waits for Load too, and answers what close gives (${thread})`, async () => {
      const vm = await createTestVM({ thread, stdlib: true });
      try {
        const rc = await vm.interpret(`import "gui/form" for Form
import "std/time" for Time
import "std/timers" for Timers
var form = Form.new()
form.onLoad {|e|
  Time.sleep(10)
  System.print("load %(e.arg), dialog %(form.isDialog())")
  Timers.after(10) { form.close(e.arg * 2) }
}
System.print("answer %(form.showDialog(21))")
`);
        expect(vm.errors()).toEqual([]);
        expect(rc).toBe(0);
        expect(vm.output()).toBe("load 21, dialog true\nanswer 42\n");
        expect(desk.windows.presented).toHaveLength(1);
      } finally {
        vm.dispose();
      }
    });
});
