import { recordingEnvironment } from "../../test-environment.ts";
import { required as requiredFixtureValue } from "../../../std/testing/required.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, spyOn, test } from "bun:test";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Console, type ConsoleSubmission } from "./console.ts";
import { ListView } from "./list-view.ts";
import type { RenderSnapshot } from "../../../platform/renderer/types.ts";

function nodes(node: RenderSnapshot): RenderSnapshot[] {
  return [node, ...node.children.flatMap(nodes)];
}
function setup(
  options: ConstructorParameters<typeof Console>[0] = {},
  host?: ReturnType<typeof recordingEnvironment>,
) {
  const widget = new Console(options);
  const renderer = host?.renderer ?? new RecordingRenderer();
  const mounted = widgetKernel(widget).mount(renderer, "console", host?.environment);
  const output = widgetKernel(widget).snapshot().children[0].id;
  const editor = () =>
    nodes(widgetKernel(widget).snapshot()).find((node) => node.kind === "code-editor");
  const prompt = editor()?.id;
  // The editor's document: what was typed (a change event, which the widget
  // does not echo back) until the widget pushes a new state (a recall, a
  // submit's clear) — every push carries the whole document.
  let pushed = editor()?.state.content.codeEditor;
  let typed = pushed?.document ?? "";
  const value = () => {
    const latest = editor()?.state.content.codeEditor;
    if (latest !== pushed) {
      pushed = latest;
      typed = latest?.document ?? "";
    }
    return typed;
  };
  const input = (text: string) => {
    value();
    typed = text;
    renderer.emit({
      type: "code-editor-change",
      id: requiredFixtureValue(prompt, "sdk/gui/internal/widgets/console.test.ts requires prompt"),
      document: text,
      userEdit: true,
    });
  };
  // The command line's keys, as the renderer reports them: Enter submits the
  // document; Up on the first line / Down on the last ask for history (the
  // renderer decides the line — see text-editing.ts).
  const key = (key: "Enter" | "ArrowUp" | "ArrowDown") =>
    key === "Enter"
      ? renderer.emit({
          type: "code-editor-submit",
          id: requiredFixtureValue(
            prompt,
            "sdk/gui/internal/widgets/console.test.ts requires prompt",
          ),
          document: value(),
        })
      : renderer.emit({
          type: "code-editor-history",
          id: requiredFixtureValue(
            prompt,
            "sdk/gui/internal/widgets/console.test.ts requires prompt",
          ),
          direction: key === "ArrowUp" ? "previous" : "next",
        });
  return { widget, renderer, mounted, output, prompt, value, input, key, editor };
}
/** The batch timer and the follow timer are nested macrotasks. A wall-clock
 * sleep can expire first when the runner is busy, so the assertion sees no
 * scroll. Drain those turns instead. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
};

test("Console batches immutable appends and renders all output kinds without evaluation", async () => {
  const { widget, mounted } = setup();
  const entry = { kind: "stdout" as const, text: "before" };
  widget.appendEntries(entry);
  entry.text = "mutated";
  widget.appendEntries([
    { kind: "result", text: "4" },
    { kind: "input", text: "> 2 + 2" },
    { kind: "error", text: "boom" },
    { kind: "info", text: "ready" },
  ]);
  expect(
    nodes(widgetKernel(widget).snapshot()).some((node) => node.state.content.text === "before"),
  ).toBe(false);
  await settle();
  const text = nodes(widgetKernel(widget).snapshot()).map((node) => node.state.content.text);
  expect(text).toContain("before");
  expect(text).not.toContain("mutated");
  for (const output of ["4", "> 2 + 2", "boom", "ready"]) expect(text).toContain(output);
  mounted.dispose();
});

test("submit emits a frozen value, clears input, and history restores the draft", () => {
  const { widget, mounted, input, key, value } = setup();
  const submitted: ConsoleSubmission[] = [];
  widget.onSubmit((event) => submitted.push(event));
  input("first");
  key("Enter");
  input("second");
  key("Enter");
  expect(submitted).toEqual([{ line: "first" }, { line: "second" }]);
  expect(Object.isFrozen(submitted[0])).toBe(true);
  expect(value()).toBe("");
  input("draft");
  key("ArrowUp");
  expect(value()).toBe("second");
  key("ArrowUp");
  expect(value()).toBe("first");
  key("ArrowDown");
  expect(value()).toBe("second");
  key("ArrowDown");
  expect(value()).toBe("draft");
  expect(widget.getHistory()).toEqual(["first", "second"]);
  mounted.dispose();
});

test("history setter copies values; blanks and adjacent duplicates are not recorded", () => {
  const { widget, mounted, input, key } = setup();
  const history = ["saved"];
  widget.setHistory(history);
  history.push("not saved");
  input("saved");
  key("Enter");
  input("  ");
  key("Enter");
  expect(widget.getHistory()).toEqual(["saved"]);
  expect(Object.isFrozen(widget.getHistory())).toBe(true);
  mounted.dispose();
});

test("the prompt is a code-editor command line that grows with its lines", () => {
  const { widget, mounted, input, key, value, editor } = setup({
    prompt: { placeholder: "Type Wren", language: "wren" },
  });
  const state = requiredFixtureValue(
    requiredFixtureValue(
      editor(),
      "the prompt is a code-editor command line that grows with its lines requires editor()",
    ).state.content.codeEditor,
    "the prompt is a code-editor command line that grows with its lines requires editor()!.state.content.codeEditor",
  );
  expect(state).toMatchObject({
    commandLine: true,
    language: "wren",
    placeholder: "Type Wren",
    wrap: false,
  });
  const changes: Array<[string, boolean]> = [];
  widget.onPromptChange((text, replaced) => changes.push([text, replaced]));
  const height = () =>
    requiredFixtureValue(
      editor(),
      "the prompt is a code-editor command line that grows with its lines requires editor()",
    ).state.layout.height;
  const one = height();
  input("one\ntwo");
  expect(height()).not.toEqual(one);
  // A multi-line entry (Shift+Enter) submits whole, and recalls whole.
  const submitted: string[] = [];
  widget.onSubmit(({ line }) => submitted.push(line));
  key("Enter");
  expect(submitted).toEqual(["one\ntwo"]);
  expect(height()).toEqual(one);
  key("ArrowUp");
  expect(value()).toBe("one\ntwo");
  // Typed text, the submit's clear and the recall, each reported once.
  expect(changes).toEqual([
    ["one\ntwo", false],
    ["", true],
    ["one\ntwo", true],
  ]);
  expect(widget.promptEditor()).not.toBeNull();
  mounted.dispose();
});

test("append follows the bottom, stays put above it, and follows again at the bottom", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  const scroll = (top: number) =>
    renderer.emit({ type: "scroll", id: output, left: 0, top, width: 400, height: 500 });
  const follows = () =>
    renderer.commands.filter(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ).length;
  widget.appendEntries({ kind: "stdout", text: "one" });
  await settle();
  expect(follows()).toBe(1);
  scroll(400);
  scroll(50);
  widget.appendEntries({ kind: "stdout", text: "two" });
  await settle();
  expect(follows()).toBe(1);
  scroll(400);
  widget.appendEntries({ kind: "stdout", text: "three" });
  await settle();
  expect(follows()).toBe(2);
  mounted.dispose();
});

test("clear cancels queued output, retains history and prompt, and disposal cancels timers", async () => {
  const { widget, mounted, input, value } = setup();
  widget.setHistory(["saved"]);
  input("draft");
  widget.appendEntries({ kind: "stdout", text: "discard" }).clear();
  await settle();
  expect(
    nodes(widgetKernel(widget).snapshot()).some((node) => node.state.content.text === "discard"),
  ).toBe(false);
  expect(widget.getHistory()).toEqual(["saved"]);
  expect(value()).toBe("draft");
  widget.appendEntries({ kind: "stdout", text: "never rendered" });
  mounted.dispose();
  await settle();
});

test("large scrollback uses a bounded virtual tree; read-only sinks have no prompt", async () => {
  const { widget, mounted, prompt } = setup({ prompt: null });
  expect(prompt).toBeUndefined();
  widget.appendEntries(
    Array.from({ length: 2200 }, (_, i) => ({ kind: "stdout", text: `line ${String(i)}` })),
  );
  for (let i = 0; i < 80; i++) {
    await Bun.sleep(25);
    if (
      nodes(widgetKernel(widget).snapshot()).some((node) => node.state.content.text === "line 2199")
    )
      break;
  }
  const rendered = nodes(widgetKernel(widget).snapshot());
  expect(rendered.some((node) => node.kind === "list")).toBe(true);
  expect(rendered.length).toBeLessThan(120);
  widget.clear().appendEntries({ kind: "stdout", text: "new session" });
  await settle();
  expect(
    nodes(widgetKernel(widget).snapshot()).some(
      (node) => node.state.content.text === "new session",
    ),
  ).toBe(true);
  mounted.dispose();
});

test("optional scrollback limit and focusPrompt commands", async () => {
  const { widget, renderer, mounted, prompt } = setup({ maxScrollback: 2 });
  widget.appendEntries(["a", "b", "c"].map((text) => ({ kind: "stdout", text })));
  await settle();
  const text = nodes(widgetKernel(widget).snapshot()).map((node) => node.state.content.text);
  expect(text).not.toContain("a");
  expect(text).toContain("b");
  expect(text).toContain("c");
  widget.focusPrompt();
  await settle();
  expect(
    renderer.commands.some((command) => command.type === "focus" && command.id === prompt),
  ).toBe(true);
  mounted.dispose();
});

test("descendant resize observations do not replace the output viewport height", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  widget.appendEntries({ kind: "stdout", text: "first" });
  await settle();
  const row = requiredFixtureValue(
    nodes(widgetKernel(widget).snapshot()).find((node) => node.state.content.text === "first"),
    'descendant resize observations do not replace the output viewport height requires nodes(widgetKernel(widget).snapshot()).find((node) => node.state.content.text === "first")',
  );
  renderer.emit({ type: "resize", id: row.id, width: 400, height: 20 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "second" });
  await settle();
  expect(
    renderer.commands.some(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ),
  ).toBe(true);
  mounted.dispose();
});

test("a follow scroll that arrives after paging up does not resume following", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  renderer.commandResults.push({ type: "scrolled", moved: true });
  widget.appendEntries({ kind: "stdout", text: "one" });
  await settle();
  // The follow actually moved, so its echo is still in flight. A no-op
  // follow is a different case and must not arm an epoch.
  renderer.emit({ type: "scroll", id: output, left: 0, top: 120, width: 400, height: 500 });
  renderer.emit({
    type: "key",
    id: output,
    kind: "down",
    key: "PageUp",
    code: "PageUp",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
  // PageUp's own movement arrives before the follow's scroll-to-end.
  renderer.emit({ type: "scroll", id: output, left: 0, top: 200, width: 400, height: 500 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 40, width: 400, height: 500 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "two" });
  await settle();
  expect(
    renderer.commands.some(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ),
  ).toBe(false);
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  widget.appendEntries({ kind: "stdout", text: "three" });
  await settle();
  expect(
    renderer.commands.some(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ),
  ).toBe(true);
  mounted.dispose();
});

test("paging up before a follow echo arrives does not resume following", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  renderer.commandResults.push({ type: "scrolled", moved: true });
  widget.appendEntries({ kind: "stdout", text: "one" });
  await settle();
  renderer.emit({
    type: "key",
    id: output,
    kind: "down",
    key: "PageUp",
    code: "PageUp",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "two" });
  await settle();
  expect(
    renderer.commands.some(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ),
  ).toBe(false);
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  widget.appendEntries({ kind: "stdout", text: "three" });
  await settle();
  expect(
    renderer.commands.some(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ),
  ).toBe(true);
  mounted.dispose();
});

test("a follow that does not scroll lets the reader resume at the bottom", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  widget.appendEntries({ kind: "stdout", text: "one" });
  await settle();
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  const row = requiredFixtureValue(
    nodes(widgetKernel(widget).snapshot()).find((node) => node.state.content.text === "one"),
    'a follow that does not scroll lets the reader resume at the bottom requires nodes(widgetKernel(widget).snapshot()).find((node) => node.state.content.text === "one")',
  );
  renderer.emit({ type: "resize", id: row.id, width: 400, height: 20 });
  await settle();
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  renderer.emit({ type: "resize", id: row.id, width: 380, height: 20 });
  await settle();
  renderer.emit({
    type: "key",
    id: output,
    kind: "down",
    key: "PageUp",
    code: "PageUp",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 40, width: 400, height: 500 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "two" });
  await settle();
  expect(
    renderer.commands.some(
      (command) => command.type === "scroll-to-end" || command.type === "scroll-into-view",
    ),
  ).toBe(true);
  mounted.dispose();
});

test("a padded output resize does not keep a virtual reader stuck to the bottom", async () => {
  const { widget, renderer, mounted, output } = setup();
  widget.appendEntries(
    Array.from({ length: 257 }, (_, i) => ({ kind: "stdout" as const, text: `line ${String(i)}` })),
  );
  await settle();
  await settle();
  const virtual = widget.childNodes[0].childNodes[0];
  renderer.emit({ type: "resize", id: virtual.id, width: 400, height: 100 });
  renderer.emit({ type: "resize", id: output, width: 400, height: 140 });
  renderer.emit({ type: "scroll", id: virtual.id, left: 0, top: 300, width: 400, height: 400 });
  renderer.emit({ type: "scroll", id: virtual.id, left: 0, top: 270, width: 400, height: 400 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "after" });
  await settle();
  expect(
    renderer.commands.some(
      (command) =>
        command.type === "scroll-to" ||
        command.type === "scroll-to-end" ||
        command.type === "scroll-into-view",
    ),
  ).toBe(false);
  mounted.dispose();
});

test("a delayed scroll observation during growth does not detach a following reader", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 400, width: 400, height: 500 });
  // Native anchoring can move upward while measured wrapped rows change
  // the extent; it is not a reader scrolling upward through stable output.
  renderer.emit({ type: "scroll", id: output, left: 0, top: 350, width: 400, height: 900 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "last" });
  await settle();
  expect(renderer.commands.some((command) => command.type === "scroll-into-view")).toBe(true);
  mounted.dispose();
});

test("busy submissions still emit values without entering history", () => {
  const { widget, mounted, input, key } = setup();
  const submitted: string[] = [];
  widget
    .setHistory(["accepted"])
    .recordHistory(false)
    .onSubmit(({ line }) => submitted.push(line));
  input("ignored while busy");
  key("Enter");
  expect(submitted).toEqual(["ignored while busy"]);
  expect(widget.getHistory()).toEqual(["accepted"]);
  widget.recordHistory(true);
  input("next");
  key("Enter");
  expect(widget.getHistory()).toEqual(["accepted", "next"]);
  mounted.dispose();
});

test("a busy submit from history keeps the next draft", () => {
  const { widget, mounted, input, key, value } = setup();
  widget.setHistory(["saved"]);
  input("in progress");
  key("ArrowUp");
  expect(value()).toBe("saved");
  widget.recordHistory(false);
  key("Enter");
  expect(value()).toBe("");
  expect(widget.getHistory()).toEqual(["saved"]);
  widget.recordHistory(true);
  input("fresh");
  key("ArrowUp");
  expect(value()).toBe("saved");
  key("ArrowDown");
  expect(value()).toBe("fresh");
  mounted.dispose();
});

test("copyOutput includes offscreen and queued entries exactly once", async () => {
  const { widget, renderer, mounted } = setup({ prompt: null });
  const entries = Array.from({ length: 500 }, (_, i) => ({
    kind: "stdout" as const,
    text: `line ${String(i)}`,
  }));
  widget.appendEntries(entries);
  await Bun.sleep(10);
  widget.copyOutput();
  expect(renderer.commands.at(-1)).toEqual({
    type: "write-clipboard",
    id: widget.id,
    text: entries.map((entry) => entry.text).join("\n"),
  });
  mounted.dispose();
});

test("virtualization restores a detached reader by entry, not the old pixel offset", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  widget.appendEntries(
    Array.from({ length: 256 }, (_, i) => ({ kind: "stdout" as const, text: `line ${String(i)}` })),
  );
  await settle();
  await settle();
  expect(nodes(widgetKernel(widget).snapshot()).some((node) => node.kind === "list")).toBe(false);
  renderer.emit({ type: "scroll", id: output, left: 0, top: 7900, width: 400, height: 8000 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 2000, width: 400, height: 8000 });
  renderer.commands.length = 0;
  widget.appendEntries({ kind: "stdout", text: "line 256" });
  await settle();
  const text = nodes(widgetKernel(widget).snapshot()).map((node) => node.state.content.text);
  expect(text).toContain("line 63");
  expect(text).not.toContain("line 0");
  const placed = renderer.commands.filter((command) => command.type === "scroll-to");
  expect(placed.at(-1)).toMatchObject({ top: 63 * 19.5 });
  mounted.dispose();
});

test("a large detached append does not restore into the new batch", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  widget.appendEntries(
    Array.from({ length: 200 }, (_, i) => ({ kind: "stdout" as const, text: `line ${String(i)}` })),
  );
  await settle();
  await settle();
  renderer.emit({ type: "scroll", id: output, left: 0, top: 3900, width: 400, height: 4000 });
  renderer.emit({ type: "scroll", id: output, left: 0, top: 2000, width: 400, height: 4000 });
  renderer.commands.length = 0;
  widget.appendEntries(
    Array.from({ length: 100 }, (_, i) => ({ kind: "stdout" as const, text: `more ${String(i)}` })),
  );
  await settle();
  const text = nodes(widgetKernel(widget).snapshot()).map((node) => node.state.content.text);
  expect(text).toContain("line 99");
  expect(text).not.toContain("line 149");
  const placed = renderer.commands.filter((command) => command.type === "scroll-to");
  expect(placed.at(-1)).toMatchObject({ top: 99 * 19.5 });
  mounted.dispose();
});

test("virtualization keeps a wrapped row instead of a pixel fraction", async () => {
  const { widget, renderer, mounted, output } = setup();
  renderer.emit({ type: "resize", id: output, width: 400, height: 100 });
  widget.appendEntries(
    Array.from({ length: 250 }, (_, i) => ({ kind: "stdout" as const, text: `line ${String(i)}` })),
  );
  await settle();
  const rows = nodes(widgetKernel(widget).snapshot()).filter((node) =>
    String(node.state.content.text).startsWith("line "),
  );
  for (const row of rows.slice(0, 10))
    renderer.emit({ type: "resize", id: row.id, width: 400, height: 40 });
  renderer.emit({
    type: "key",
    id: output,
    kind: "down",
    key: "PageUp",
    code: "PageUp",
    modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    repeat: false,
    composing: false,
  });
  // Ten 40px rows plus 8px padding. A fraction of an 8000px extent would
  // pick a much later entry.
  renderer.emit({ type: "scroll", id: output, left: 0, top: 408, width: 400, height: 8000 });
  renderer.commands.length = 0;
  widget.appendEntries(
    Array.from({ length: 10 }, (_, i) => ({ kind: "stdout" as const, text: `more ${String(i)}` })),
  );
  await settle();
  await settle();
  const virtual = widget.childNodes[0].childNodes[0];
  expect(virtual).toBeInstanceOf(ListView);
  if (!(virtual instanceof ListView)) return;
  expect(virtual.visibleRange().start).toBe(2);
  expect(
    renderer.commands.some((command) => command.type === "scroll-to" && command.top === 400),
  ).toBe(true);
  mounted.dispose();
});

test("crossing the virtual threshold and clear both dispose the previous output", async () => {
  const { widget, mounted } = setup();
  widget.appendEntries({ kind: "stdout", text: "first" });
  await settle();
  const output = widget.childNodes[0];
  const first = output.childNodes[0];
  widget.appendEntries(
    Array.from({ length: 256 }, (_, i) => ({ kind: "stdout" as const, text: `line ${String(i)}` })),
  );
  await settle();
  await settle();
  expect(first.lifecycle).toBe("disposed");
  const virtual = output.childNodes[0];
  expect(virtual.lifecycle).not.toBe("disposed");

  widget.clear();
  expect(virtual.lifecycle).toBe("disposed");
  expect(output.childNodes).toHaveLength(0);

  widget.appendEntries({ kind: "stdout", text: "after" });
  await settle();
  expect(output.childNodes.some((child) => child === virtual)).toBe(false);
  expect(
    nodes(widgetKernel(widget).snapshot()).some((node) => node.state.content.text === "after"),
  ).toBe(true);
  mounted.dispose();
});

test("a linked entry reports its link when clicked; plain entries are not clickable", async () => {
  const { widget, renderer, mounted } = setup({ prompt: null });
  const activated: unknown[] = [];
  widget.onLinkActivate((entry) => activated.push(entry));
  widget.appendEntries([
    { kind: "error", text: "main:3: boom", link: "3" },
    { kind: "stdout", text: "plain" },
  ]);
  await settle();
  const all = nodes(widgetKernel(widget).snapshot());
  const linked = requiredFixtureValue(
    all.find((node) => node.state.content.text === "main:3: boom"),
    'a linked entry reports its link when clicked; plain entries are not clickable requires all.find((node) => node.state.content.text === "main:3: boom")',
  );
  const plain = requiredFixtureValue(
    all.find((node) => node.state.content.text === "plain"),
    'a linked entry reports its link when clicked; plain entries are not clickable requires all.find((node) => node.state.content.text === "plain")',
  );
  const press = (id: typeof linked.id) =>
    renderer.emit({
      type: "press",
      id,
      button: 0,
      clientX: 1,
      clientY: 1,
      clickCount: 1,
      bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
      modifiers: { shift: false, ctrl: false, meta: false, alt: false },
    });
  press(plain.id);
  press(linked.id);
  expect(activated).toEqual([{ kind: "error", text: "main:3: boom", link: "3" }]);
  mounted.dispose();
});

test("async submissions retain the original owner, frozen event, and live subscriber iteration", async () => {
  const host = recordingEnvironment();
  const { widget, mounted, input, key, value } = setup({}, host);
  const pending = Promise.withResolvers<number>();
  const failure = { evaluator: "failed" };
  const order: string[] = [];
  const events: ConsoleSubmission[] = [];
  const own = spyOn(host.environment.retirement, "own");
  widget.onPromptChange((_text, replaced) => {
    if (replaced) order.push("clear");
  });
  widget.onHistoryChange(() => order.push("history"));
  widget
    .onSubmit(function (this: unknown, event) {
      expect(this).toBeUndefined();
      expect(value()).toBe("");
      expect(widget.getHistory()).toEqual(["evaluate()"]);
      expect(Object.isFrozen(event)).toBe(true);
      events.push(event);
      order.push("first");
      widget.dispose();
      widget.onSubmit((later) => {
        events.push(later);
        order.push("added");
      });
      return pending.promise;
    })
    .onSubmit((event) => {
      events.push(event);
      order.push("second");
      return 42;
    });
  try {
    input("evaluate()");
    key("Enter");
    expect(order).toEqual(["clear", "history", "first", "second", "added"]);
    expect(events).toHaveLength(3);
    expect(events[1]).toBe(events[0]);
    expect(events[2]).toBe(events[0]);
    expect(own).toHaveBeenCalledWith(pending.promise);
    let finished = false;
    const retirement = host.environment.retirement.settled().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    pending.reject(failure);
    expect(await retirement).toBe(failure);
  } finally {
    pending.resolve(42);
    own.mockRestore();
    mounted.dispose();
    host.environment.dispose();
  }
});

test("an eager subscriber throw preserves earlier pending work and stops later subscribers", async () => {
  const host = recordingEnvironment();
  const { widget, mounted, input, key, value } = setup({}, host);
  const pending = Promise.withResolvers<number>();
  const failure = { evaluator: "retirement failed" };
  const synchronousFailure = new Error("subscriber failed");
  let afterThrow = false;
  widget
    .onSubmit(() => pending.promise)
    .onSubmit(() => pending.promise)
    .onSubmit(() => {
      throw synchronousFailure;
    })
    .onSubmit(() => {
      afterThrow = true;
    });
  try {
    input("run()");
    expect(() => key("Enter")).toThrow(synchronousFailure);
    expect(afterThrow).toBe(false);
    expect(value()).toBe("");
    expect(widget.getHistory()).toEqual(["run()"]);
    const retirement = host.environment.retirement.settled().then(
      () => ({ kind: "resolved" as const }),
      (error: unknown) => ({ kind: "rejected" as const, error }),
    );
    pending.reject(failure);
    expect(await retirement).toEqual({ kind: "rejected", error: failure });
  } finally {
    pending.resolve(42);
    mounted.dispose();
    host.environment.dispose();
  }
});

test("headless submissions report a shared pending rejection once", async () => {
  const { widget, mounted, input, key } = setup();
  const pending = Promise.withResolvers<number>();
  const failure = { evaluator: "unavailable" };
  const log = spyOn(console, "error").mockImplementation(() => {});
  widget.onSubmit(() => pending.promise);
  try {
    input("first()");
    key("Enter");
    input("second()");
    key("Enter");
    pending.reject(failure);
    await Bun.sleep(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[console] submit rejected:", failure);
  } finally {
    pending.resolve(42);
    log.mockRestore();
    mounted.dispose();
  }
});
