import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../gui/widget-kernel.ts";
import { Input } from "../gui/internal/widgets/input.ts";
import { widgetKernel } from "../gui/internal/widget-kernel-access.ts";
import { Window, windowSystem } from "../gui/internal/widgets/window.ts";
import type { RenderCommand, RenderResult } from "../platform/renderer/types.ts";
import { defineService, implement, method } from "./bindings/define.ts";
import { t } from "./bindings/types.ts";
import { Widget as WidgetDesc } from "./generated/gui/toolkit/index.ts";
import { wrapWidget } from "./generated/gui/toolkit/host.ts";
import { createTestVM, deferred, tick } from "./test-vm.ts";

const Probe = defineService("ScribeKeyProbe", {
  description: "Hands a Scribe-created widget to the renderer test.",
  methods: { keep: method({ widget: t.handle(WidgetDesc) }, t.void, "Keeps a widget.") },
});

const WaitProbe = defineService("ScribeWaitProbe", {
  description: "Parks a Scribe key handler until its test answers.",
  methods: {
    keep: method({ widget: t.handle(WidgetDesc) }, t.void, "Keeps a widget."),
    wait: method({}, t.void, "Waits until the host answers."),
  },
});

for (const thread of ["main", "worker"] as const)
  test(`Scribe ${thread} VM filters digits and prevents Window defaults`, async () => {
    const kept: WidgetNode[] = [];
    const vm = await createTestVM({
      thread,
      stdlib: true,
      hosts: {
        bindings: [
          implement(Probe, { keep: ({ widget }) => void kept.push(wrapWidget.unwrap(widget)) }),
        ],
        classes: [],
      },
    });
    try {
      expect(
        await vm.interpret(`
class ScribeKeyProbe {
  static keep(w) { Host.callJSON("scribekeyprobe.keep", {"widget": Refs_.ref(w)}) }
}
import "gui/toolkit" for Window, Input, Button
import "gui/commands" for Command
var field = Input.new()
field.onKeyDown {|e|
  if (e.key == "1") e.preventDefault()
}
field.onKeys {|e|
  if (e.key == "2") e.preventDefault()
}
var cancel = Button.new("Cancel").cancelButton(true)
cancel.onClick {|e| System.print("canceled") }
var win = Window.new().children([field, cancel])
win.onKeyDown {|e|
  if (e.ctrl && e.key == "s") {
    e.preventDefault()
    System.print("blocked-save")
  }
}
win.onKey {|e|
  if (e.key == "Escape") {
    e.preventDefault()
    System.print("blocked-cancel")
  }
}
win.addCommand(Command.new("save", "Save").shortcut("ctrl+s").onRun {|e| System.print("saved") })
ScribeKeyProbe.keep(field)
ScribeKeyProbe.keep(win)
`),
      ).toBe(0);
      expect(vm.errors()).toEqual([]);
      const field = kept[0];
      if (!(field instanceof Input)) throw new Error("Expected Scribe Input");
      const win = kept[1];
      if (!(win instanceof Window)) throw new Error("Expected Scribe Window");
      const renderer = new (class extends RecordingRenderer {
        override command(
          tree: Parameters<RecordingRenderer["command"]>[0],
          command: RenderCommand,
        ): RenderResult {
          if (command.type === "read-text-selection")
            return { type: "text-selection", selection: null };
          return super.command(tree, command);
        }
      })();
      const mounted = widgetKernel(win).mount(renderer, "desktop");
      windowSystem(win).reveal(false);
      mounted.selectInputLead(true);
      const inputs = renderer.mounts[0].inputs;
      inputs.observeFocus({ id: field.id, focused: true });
      const send = (key: string, ctrl = false) =>
        inputs.key({
          kind: "down",
          key,
          code: `Key${key.toUpperCase()}`,
          keyCode: key.toUpperCase().charCodeAt(0),
          location: 0,
          repeat: false,
          composing: false,
          shift: false,
          alt: false,
          ctrl,
          meta: false,
          inText: true,
          preventDefault() {},
          consume() {},
        });
      const until = async (ready: () => boolean) => {
        const deadline = performance.now() + 2000;
        while (!ready() && performance.now() < deadline) await tick();
      };
      try {
        for (const letter of "a1b2") send(letter);
        await until(() => field.getValue() === "ab");
        expect(field.getValue()).toBe("ab");
        send("s", true);
        await until(() => vm.output().includes("blocked-save"));
        expect(vm.output()).toContain("blocked-save");
        send("z");
        await until(() => field.getValue() === "abz");
        expect(field.getValue()).toBe("abz");
        expect(vm.output()).not.toContain("saved");
        send("Escape");
        await until(() => vm.output().includes("blocked-cancel"));
        expect(vm.output()).toContain("blocked-cancel");
        send("y");
        await until(() => field.getValue() === "abzy");
        expect(field.getValue()).toBe("abzy");
        expect(vm.output()).not.toContain("canceled");
        expect(vm.errors()).toEqual([]);
      } finally {
        mounted.dispose();
      }
    } finally {
      await vm.dispose();
    }
  });

for (const thread of ["main", "worker"] as const)
  test(`Scribe ${thread} VM releases a typed key default when its handler first waits`, async () => {
    const kept: WidgetNode[] = [];
    const waiting = deferred<undefined>();
    let waitStarted = false;
    const hasWaitStarted = (): boolean => waitStarted;
    const vm = await createTestVM({
      thread,
      stdlib: true,
      hosts: {
        bindings: [
          implement(WaitProbe, {
            keep: ({ widget }) => void kept.push(wrapWidget.unwrap(widget)),
            wait: () => {
              waitStarted = true;
              return waiting.promise;
            },
          }),
        ],
        classes: [],
      },
    });
    try {
      expect(
        await vm.interpret(`
class ScribeWaitProbe {
  static keep(w) { Host.callJSON("scribewaitprobe.keep", {"widget": Refs_.ref(w)}) }
  static wait() { Host.callJSON("scribewaitprobe.wait", {}) }
}
import "gui/toolkit" for Input
var field = Input.new()
field.onKeyDown {|e|
  if (e.key == "f") Fiber.abort("key failed")
  ScribeWaitProbe.wait()
}
ScribeWaitProbe.keep(field)
`),
      ).toBe(0);
      const field = kept[0];
      if (!(field instanceof Input)) throw new Error("Expected Scribe Input");
      const renderer = new (class extends RecordingRenderer {
        override command(
          tree: Parameters<RecordingRenderer["command"]>[0],
          command: RenderCommand,
        ): RenderResult {
          if (command.type === "read-text-selection")
            return { type: "text-selection", selection: null };
          return super.command(tree, command);
        }
      })();
      const mounted = widgetKernel(field).mount(renderer, "scribe-wait");
      mounted.selectInputLead(true);
      const inputs = renderer.mounts[0].inputs;
      inputs.observeFocus({ id: field.id, focused: true });
      try {
        expect(
          inputs.key({
            kind: "down",
            key: "w",
            code: "KeyW",
            keyCode: 87,
            location: 0,
            repeat: false,
            composing: false,
            shift: false,
            alt: false,
            ctrl: false,
            meta: false,
            inText: true,
            preventDefault() {},
            consume() {},
          }),
        ).toMatchObject({ held: true });
        const waitDeadline = performance.now() + 900;
        while ((!hasWaitStarted() || field.getValue() !== "w") && performance.now() < waitDeadline)
          await tick();
        expect(hasWaitStarted()).toBe(true);
        expect(field.getValue()).toBe("w");
        expect(vm.errors()).toEqual([]);
        waiting.resolve(undefined);
        await tick();
        expect(
          inputs.key({
            kind: "down",
            key: "f",
            code: "KeyF",
            keyCode: 70,
            location: 0,
            repeat: false,
            composing: false,
            shift: false,
            alt: false,
            ctrl: false,
            meta: false,
            inText: true,
            preventDefault() {},
            consume() {},
          }),
        ).toMatchObject({ held: true });
        const failureDeadline = performance.now() + 900;
        while (field.getValue() !== "wf" && performance.now() < failureDeadline) await tick();
        expect(field.getValue()).toBe("wf");
        expect(vm.errors().some((error) => error.message === "key failed")).toBe(true);
      } finally {
        waiting.resolve(undefined);
        await tick();
        mounted.dispose();
      }
    } finally {
      await vm.dispose();
    }
  });
