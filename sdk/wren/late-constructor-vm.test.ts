// A handle class's host constructor is also a late constructor
// (`late<Name>_`, emit-wren.ts ctorLines): it makes the host object for an
// object already allocated. Wren runs a superclass's constructor only
// through `super(…)`, so a subclass whose own constructor does not call it
// makes its host object on first use with it.

import { afterAll, describe, expect, test } from "bun:test";
import { createTestVM } from "./test-vm.ts";
import { recordingEnvironment } from "../gui/test-environment.ts";
import { installDesktopEnvironment } from "../system/environment/internal/ui-environment.ts";

const desk = recordingEnvironment();
const release = installDesktopEnvironment(desk.environment);
afterAll(release);

describe("late constructors", () => {
  test("a subclass that never calls super makes its host object on first use", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const rc = await vm.interpret(`import "gui/toolkit" for Window
class Note is Window {
  construct new(path) { _path = path }
  id_ {
    if (_made != true) {
      _made = true
      lateNew_({"frame": {"name": "note", "noResize": true}})
    }
    return super.id_
  }
  path { _path }
}
var note = Note.new("a.txt").title("Hello")
System.print([note.path, note.getTitle(), note.isLoaded()])
`);
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("[a.txt, Hello, false]\n");
    } finally {
      await vm.dispose();
    }
  });

  test("each arity's constructor still makes its object, defaults filled in", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const rc = await vm.interpret(`import "gui/toolkit" for Button
import "gui/toolkit" for Window
System.print([Button.new().getText(), Button.new("OK").getText(), Window.new().isLoaded()])
`);
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("[, OK, false]\n");
    } finally {
      await vm.dispose();
    }
  });

  test("a late constructor runs once: a second one aborts before making another host object", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      await vm.interpret(`import "gui/toolkit" for Window
class Twice is Window {
  construct new() {
    lateNew_(null)
    lateNew_(null)
  }
}
Twice.new()
`);
      expect(vm.errors().map((e) => e.message)).toContain(
        "Window is made already: its constructor runs once.",
      );
    } finally {
      await vm.dispose();
    }
  });

  test("a constructor reaches its own class's late constructor, never a subclass's", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      const rc = await vm.interpret(`import "gui/toolkit" for Window
class Odd is Window {
  construct new() { super({"frame": {"name": "odd"}}) }
  // A method of the subclass's own, named like the late constructor.
  lateNew_(options) { System.print("the subclass's lateNew_") }
}
System.print(Odd.new().isLoaded())
`);
      expect(vm.errors()).toEqual([]);
      expect(rc).toBe(0);
      expect(vm.output()).toBe("false\n");
    } finally {
      await vm.dispose();
    }
  });

  test("a late constructor checks its arguments as the constructor does", async () => {
    const vm = await createTestVM({ stdlib: true });
    try {
      await vm.interpret(`import "gui/toolkit" for Window
class Bad is Window {
  construct new() { lateNew_(3) }
}
Bad.new()
`);
      expect(vm.errors().map((e) => e.message)).toContain("Expected 'Map' argument for 'options'");
    } finally {
      await vm.dispose();
    }
  });
});
