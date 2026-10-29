import { expect, test } from "bun:test";
import { RecordingRenderer, type WidgetNode } from "../../sdk/gui/widget-kernel.ts";
import { Window, windowSystem } from "../../sdk/gui/internal/widgets/window.ts";
import type { RenderCommand, RenderResult } from "../../sdk/platform/renderer/types.ts";
import { defineService, implement, method } from "../../sdk/wren/bindings/define.ts";
import { t } from "../../sdk/wren/bindings/types.ts";
import { Widget as WidgetDesc } from "../../sdk/wren/generated/gui/toolkit/index.ts";
import { wrapWidget } from "../../sdk/wren/generated/gui/toolkit/host.ts";
import { createTestVM, tick } from "../../sdk/wren/test-vm.ts";

const Probe = defineService("ScribeKeyProbe", {
  description: "Hands a Scribe-created widget to the renderer test.",
  methods: { keep: method({ widget: t.handle(WidgetDesc) }, t.void, "Keeps a widget.") },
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
  if (e.ctrl && e.key == "s") e.preventDefault()
}
win.onKey {|e|
  if (e.key == "Escape") e.preventDefault()
}
win.addCommand(Command.new("save", "Save").shortcut("ctrl+s").onRun {|e| System.print("saved") })
ScribeKeyProbe.keep(field)
ScribeKeyProbe.keep(win)
`),
      ).toBe(0);
      expect(vm.errors()).toEqual([]);
      const field = kept[0]!;
      const win = kept[1]! as Window;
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
      const mounted = win.mount(renderer, "desktop");
      windowSystem(win).reveal(false);
      mounted.selectInputLead(true);
      const inputs = renderer.mounts[0]!.inputs;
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
      try {
        for (const letter of "a1b2") send(letter);
        for (let i = 0; i < 20 && field.getValue() !== "ab"; i++) await tick();
        expect(field.getValue()).toBe("ab");
        send("s", true);
        for (let i = 0; i < 5; i++) await tick();
        expect(vm.output()).not.toContain("saved");
        send("Escape");
        for (let i = 0; i < 5; i++) await tick();
        expect(vm.output()).not.toContain("canceled");
        expect(vm.errors()).toEqual([]);
      } finally {
        mounted.dispose();
      }
    } finally {
      vm.dispose();
    }
  });
