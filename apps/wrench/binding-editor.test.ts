import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { CodeEditor, Select, type Widget } from "../../sdk/gui/toolkit.ts";
import { recordingEnvironment } from "../../sdk/gui/test-environment.ts";
import { root } from "../../sdk/std/signal.ts";
import { buildBindingEditor } from "./binding-editor.ts";
import type { BindingSource } from "./binding-selector.ts";

const source: BindingSource = {
  object: "count",
  property: "Value",
  expression: "count",
  valueExpression: "count.value",
  writable: true,
};
function setup(initial: string, preferCustom = false) {
  return root((dispose) => {
    const { environment, renderer } = recordingEnvironment();
    const editor = buildBindingEditor({
      initial,
      preferCustom,
      sources: [source],
      customEditor: new CodeEditor().doc(initial),
      onFormula() {},
      submit() {},
    });
    const mounted = environment.mount(editor.root);
    const find = (label: string): Widget => {
      const visit = (node: Widget): Widget | undefined =>
        node.state.semantics.label === label
          ? node
          : node.childNodes.map((child) => visit(child as Widget)).find(Boolean);
      return requiredFixtureValue(
        visit(editor.root),
        "apps/wrench/binding-editor.test.ts requires visit(editor.root)",
      );
    };
    return {
      editor,
      mode: find("Binding mode") as Select,
      change(label: string, value: string, checked: boolean | null = null) {
        renderer.emit({ type: "change", id: find(label).id, value, checked });
      },
      dispose() {
        mounted.unmount();
        dispose();
      },
    };
  });
}

test("an expression action opens a new binding in custom mode", () => {
  const s = setup("", true);
  try {
    expect(s.mode.getValue()).toBe("custom");
    expect(s.editor.canWriteBack.get()).toBe(true);
  } finally {
    s.dispose();
  }
});

test("source selection requires a source, transforms disable write-back and empty transforms cannot commit", () => {
  const s = setup("");
  try {
    expect(s.editor.ready.get()).toBe(false);
    s.change("Source object", "count");
    expect(s.editor.expression.get()).toBe("count");
    expect(s.editor.ready.get()).toBe(true);
    expect(s.editor.canWriteBack.get()).toBe(true);
    s.change("Transform value", "", true);
    expect(s.editor.canWriteBack.get()).toBe(false);
    expect(s.editor.ready.get()).toBe(false);
    s.change("Transform value", "", false);
    expect(s.editor.canWriteBack.get()).toBe(true);
    expect(s.editor.ready.get()).toBe(true);
  } finally {
    s.dispose();
  }
});

test("visiting the picker does not discard an arbitrary custom expression", () => {
  const s = setup("count.value + other.value");
  try {
    s.change("Binding mode", "source");
    expect(s.editor.ready.get()).toBe(false);
    s.change("Binding mode", "custom");
    expect(s.editor.expression.get()).toBe("count.value + other.value");
  } finally {
    s.dispose();
  }
});

test("a transformed binding reopens with its source and transform intact", () => {
  const s = setup("Fn.new {|value| value * 2 }.call(count.value)");
  try {
    expect(s.editor.expression.get()).toBe("Fn.new {|value| value * 2 }.call(count.value)");
    expect(s.editor.canWriteBack.get()).toBe(false);
    expect(s.editor.ready.get()).toBe(true);
    s.change("Binding mode", "custom");
    expect(s.editor.expression.get()).toBe("Fn.new {|value| value * 2 }.call(count.value)");
    s.change("Binding mode", "source");
    expect(s.editor.expression.get()).toBe("Fn.new {|value| value * 2 }.call(count.value)");
  } finally {
    s.dispose();
  }
});
