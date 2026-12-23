import { required as requiredFixtureValue } from "../../std/testing/required.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { expect, test } from "bun:test";
import type { KeyInput } from "../../platform/keyboard.ts";
import { RecordingRenderer } from "../widget-kernel.ts";
import type { RenderCommand, RenderResult } from "../../platform/renderer/types.ts";
import { Input } from "./widgets/input.ts";
import { Button } from "./widgets/button.ts";
import { Window, windowSystem } from "./widgets/window.ts";
import { Command } from "../commands.ts";
import { bindTestStorage } from "../../platform/storage-test-fixture.ts";
import {
  beginKeyHold,
  deferKeyDefault,
  setKeyHoldCeilingForTest,
  withKeyHold,
  type KeyDeferral,
} from "./key-hold.ts";

const key = (name = "a", over: Partial<KeyInput> = {}): KeyInput => ({
  kind: "down",
  key: name,
  code: `Key${name.toUpperCase()}`,
  keyCode: name.charCodeAt(0),
  location: 0,
  repeat: false,
  shift: false,
  ctrl: false,
  alt: false,
  meta: false,
  inText: true,
  composing: false,
  preventDefault() {},
  consume() {},
  ...over,
});

test("an explicit held key replays only after its answer", () => {
  const replayed: string[] = [];
  const hold = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  const answer = requiredFixtureValue(
    withKeyHold(hold, () => deferKeyDefault({ origin: "widget" })),
    'an explicit held key replays only after its answer requires withKeyHold(hold, () => deferKeyDefault({ origin: "widget" }))',
  );
  expect(hold.commit()).toEqual({ held: true, prevented: false });
  expect(replayed).toEqual([]);
  answer.answer("default");
  expect(replayed).toEqual(["a"]);
  answer.answer("prevent");
  expect(replayed).toEqual(["a"]);
});

test("hold trace records answer latency and the replay executor", () => {
  const release = bindTestStorage(new Map([["yore.focus.keyHoldDebug", "1"]]));
  const log = console.log;
  const lines: string[] = [];
  console.log = (...parts) => void lines.push(parts.join(" "));
  try {
    const hold = beginKeyHold({
      scope: {},
      sample: key(),
      control: "replay",
      replay: () => "control",
    });
    const answer = hold.defer("widget");
    hold.commit();
    answer.answer("default");
    const answered = lines.find((line) => line.includes("[focus-key-hold] answer"));
    const replayed = lines.find((line) => line.includes("[focus-key-hold] replay"));
    expect(answered).toContain('"ms":');
    expect(answered).toContain('"source":"widget"');
    expect(replayed).toContain('"executor":"control"');
  } finally {
    console.log = log;
    release();
  }
});

test("Window and widget replay Enter, Escape, access and command keys only after answers", () => {
  const actions: string[] = [];
  const field = new Input();
  const win = new Window({ frame: { name: "key-hold-integration" } }).children([
    field,
    new Button("OK")
      .defaultButton(true)
      .onClick(() => void actions.push(`default:${field.getValue()}`)),
    new Button("Cancel").cancelButton(true).onClick(() => void actions.push("cancel")),
    new Button("&Apply").onClick(() => void actions.push("access")),
  ]);
  win.addCommand(new Command("save").shortcut("ctrl+s").onRun(() => void actions.push("save")));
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
  renderer.focusOutcome = "confirmed";
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  windowSystem(win).reveal(false);
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  let answer: KeyDeferral | null = null;
  const readAnswer = (): KeyDeferral | null => answer;
  field.onKeyDown((e) => {
    if (["a", "Enter", "Escape", "s"].includes(e.key) || e.alt) answer = deferKeyDefault();
  });
  const send = (name: string, over: Partial<KeyInput> = {}) =>
    inputs.key(
      key(name, {
        code: name.length === 1 ? `Key${name.toUpperCase()}` : name,
        inText: true,
        ...over,
      }),
    );
  try {
    expect(send("a")).toMatchObject({ held: true, nativeDefault: "suppress" });
    expect(field.getValue()).toBe("");
    requiredFixtureValue(
      readAnswer(),
      "Window and widget replay Enter, Escape, access and command keys only after answers requires answer",
    ).answer("default");
    expect(field.getValue()).toBe("a");
    for (const [name, over, action] of [
      ["Enter", {}, "default:a"],
      ["Escape", {}, "cancel"],
      ["a", { alt: true, code: "KeyA" }, "access"],
      ["s", { ctrl: true }, "save"],
    ] as const) {
      if (name === "s") inputs.observeFocus({ id: field.id, focused: true });
      answer = null;
      const result = send(name, over);
      expect(result).toMatchObject({ held: true });
      expect(actions).not.toContain(action);
      requiredFixtureValue(
        readAnswer(),
        "Window and widget replay Enter, Escape, access and command keys only after answers requires answer",
      ).answer("default");
      expect(actions).toContain(action);
    }
  } finally {
    mounted.dispose();
  }
});

test("a Window shortcut hold keeps its Default action ahead of a later field character", () => {
  const answers: KeyDeferral[] = [];
  const pressedWith: string[] = [];
  const field = new Input();
  const win = new Window({ frame: { name: "key-hold-fifo" } }).children([
    field,
    new Button("OK").defaultButton(true).onClick(() => void pressedWith.push(field.getValue())),
  ]);
  field.onKeyDown(
    () =>
      void answers.push(
        requiredFixtureValue(
          deferKeyDefault(),
          "a Window shortcut hold keeps its Default action ahead of a later field character requires deferKeyDefault()",
        ),
      ),
  );
  win.onKey((e) => {
    if (e.key === "Enter")
      answers.push(
        requiredFixtureValue(
          deferKeyDefault({ origin: "window" }),
          'a Window shortcut hold keeps its Default action ahead of a later field character requires deferKeyDefault({ origin: "window" })',
        ),
      );
  });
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
  try {
    expect(inputs.key(key("Enter", { code: "Enter", inText: true }))).toMatchObject({ held: true });
    expect(inputs.key(key("b", { inText: true }))).toMatchObject({ held: true });
    answers[0].answer("default");
    expect(answers).toHaveLength(3);
    answers[1].answer("default");
    answers[2].answer("default");
    expect(pressedWith).toEqual([""]);
    expect(field.getValue()).toBe("b");
  } finally {
    mounted.dispose();
  }
});

test("a Window command deferred beside a TypeScript prevent still runs once", () => {
  const runs: string[] = [];
  const field = new Input();
  let answer: KeyDeferral | null = null;
  const readAnswer = (): KeyDeferral | null => answer;
  field.onKeyDown((e) => {
    answer = deferKeyDefault();
    e.preventDefault();
  });
  const win = new Window({ frame: { name: "key-hold-command" } }).child(field);
  win.addCommand(new Command("save").shortcut("ctrl+s").onRun(() => void runs.push("save")));
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  windowSystem(win).reveal(false);
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  try {
    inputs.key(key("s", { code: "KeyS", ctrl: true, inText: true }));
    expect(runs).toEqual(["save"]);
    requiredFixtureValue(
      readAnswer(),
      "a Window command deferred beside a TypeScript prevent still runs once requires answer",
    ).answer("default");
    expect(runs).toEqual(["save"]);
  } finally {
    mounted.dispose();
  }
});

test("Window command and Escape shortcut respect a Wren-style prevent answer", () => {
  const actions: string[] = [];
  const field = new Input();
  const win = new Window({ frame: { name: "key-hold-prevent" } }).children([
    field,
    new Button("Cancel").cancelButton(true).onClick(() => void actions.push("cancel")),
  ]);
  win.addCommand(new Command("save").shortcut("ctrl+s").onRun(() => void actions.push("save")));
  let answer: KeyDeferral | null = null;
  const readAnswer = (): KeyDeferral | null => answer;
  field.onKeyDown((e) => {
    if (e.key === "s") answer = deferKeyDefault();
  });
  win.onKey((e) => {
    if (e.key === "Escape") answer = deferKeyDefault({ origin: "window" });
  });
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  windowSystem(win).reveal(false);
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  try {
    expect(inputs.key(key("s", { code: "KeyS", ctrl: true, inText: true }))).toMatchObject({
      held: true,
    });
    requiredFixtureValue(
      readAnswer(),
      "Window command and Escape shortcut respect a Wren-style prevent answer requires answer",
    ).answer("prevent");
    expect(actions).toEqual([]);
    expect(inputs.key(key("Escape", { code: "Escape", inText: true }))).toMatchObject({
      held: true,
    });
    requiredFixtureValue(
      readAnswer(),
      "Window command and Escape shortcut respect a Wren-style prevent answer requires answer",
    ).answer("prevent");
    expect(actions).toEqual([]);
  } finally {
    mounted.dispose();
  }
});

test("native, composing and key-up samples do not hold a focused Input", () => {
  const field = new Input();
  field.onKeyDown(() => void deferKeyDefault());
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(field).mount(renderer, "root");
  mounted.selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });
  try {
    for (const sample of [
      key("ArrowLeft", { code: "ArrowLeft", inText: true }),
      key("a", { composing: true, inText: true }),
      key("z", { ctrl: true, inText: true }),
      key("a", { kind: "up", inText: true }),
    ])
      expect(inputs.key(sample).held).not.toBe(true);
  } finally {
    mounted.dispose();
  }
});

test("a disposed root drops its held replay, while a sheet root answers independently", () => {
  const events: string[] = [];
  let parentAlive = true;
  const parent = beginKeyHold({
    scope: {},
    sample: key("a"),
    control: "replay",
    alive: () => parentAlive,
    replay: () => events.push("parent"),
  });
  const parentAnswer = parent.defer("widget");
  expect(parent.commit().held).toBe(true);
  const sheet = beginKeyHold({
    scope: {},
    sample: key("b"),
    control: "replay",
    replay: () => events.push("sheet"),
  });
  const sheetAnswer = sheet.defer("widget");
  expect(sheet.commit().held).toBe(true);
  sheetAnswer.answer("default");
  expect(events).toEqual(["sheet"]);
  parentAlive = false;
  parentAnswer.answer("default");
  expect(events).toEqual(["sheet"]);
});

test("holds on one root replay in keydown order even when answered out of order", () => {
  const scope = {};
  const replayed: string[] = [];
  const make = (name: string) => {
    const hold = beginKeyHold({
      scope,
      sample: key(name),
      control: "replay",
      replay: () => replayed.push(name),
    });
    const answer = hold.defer("widget");
    expect(hold.commit().held).toBe(true);
    return answer;
  };
  const a = make("a");
  const b = make("b");
  b.answer("default");
  expect(replayed).toEqual([]);
  a.answer("default");
  expect(replayed).toEqual(["a", "b"]);
});

test("a window handler does not hold typing, but holds its command chord", () => {
  const replayed: string[] = [];
  const plain = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  plain.defer("window");
  expect(plain.commit().held).toBe(false);
  const chord = beginKeyHold({
    scope: {},
    sample: key("s", { ctrl: true }),
    control: "none",
    replay: () => replayed.push("s"),
  });
  const answer = chord.defer("window");
  expect(chord.commit().held).toBe(true);
  answer.answer("prevent");
  expect(replayed).toEqual([]);
});

const explicitKeys: readonly [name: string, code: string][] = [
  ["p", "KeyP"],
  [" ", "Space"],
  ["ArrowLeft", "ArrowLeft"],
];
for (const [name, code] of explicitKeys)
  test(`an explicit desktop layer holds its ${code} command for the window handler`, () => {
    const replayed: string[] = [];
    const hold = beginKeyHold({
      scope: {},
      sample: key(name, { code, inText: false }),
      control: null,
      commandChord: true,
      replay: () => replayed.push("command"),
    });
    const answer = hold.defer("window");
    expect(hold.commit().held).toBe(true);
    answer.answer("default");
    expect(replayed).toEqual(["command"]);
  });

test("a synchronous answer or TypeScript consume leaves no pending hold", () => {
  const replayed: string[] = [];
  const sync = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  sync.defer("widget").answer("default");
  expect(sync.commit().held).toBe(false);
  const consumed = beginKeyHold({
    scope: {},
    sample: key(),
    control: "replay",
    replay: () => replayed.push("a"),
  });
  consumed.defer("widget");
  expect(consumed.commit(true).held).toBe(false);
  expect(replayed).toEqual([]);
});

test("the ceiling replays a waiting key and ignores a late prevent; debugger pause suspends it", async () => {
  const restore = setKeyHoldCeilingForTest(20);
  const warn = console.warn;
  console.warn = () => {};
  try {
    let paused = true;
    const replayed: string[] = [];
    const hold = beginKeyHold({
      scope: {},
      sample: key(),
      control: "replay",
      replay: () => replayed.push("a"),
    });
    const answer = hold.defer("widget", () => paused);
    expect(hold.commit().held).toBe(true);
    await Bun.sleep(35);
    expect(replayed).toEqual([]);
    paused = false;
    await Bun.sleep(35);
    expect(replayed).toEqual(["a"]);
    answer.answer("prevent");
    expect(replayed).toEqual(["a"]);
  } finally {
    console.warn = warn;
    restore();
  }
});

test("Enter in text no widget owns is not held: nothing could apply it later", () => {
  const win = new Window({ frame: { name: "unowned-text" } }).children([new Input()]);
  const renderer = new RecordingRenderer();
  const mounted = widgetKernel(win).mount(renderer, "desktop");
  windowSystem(win).reveal(false);
  mounted.selectInputLead(true);
  win.onKey(() => void deferKeyDefault());
  const inputs = renderer.mounts[0].inputs;
  // A rich-text editor's own field: Enter is its. Undo is the Edit command's.
  expect(inputs.key(key("Enter", { inMultilineText: true })).nativeDefault).toBe("allow");
  expect(inputs.key(key("z", { ctrl: true })).nativeDefault).toBe("suppress");
  // With no text focused, Enter waits for the window's answer.
  expect(inputs.key(key("Enter", { inText: false })).nativeDefault).toBe("suppress");
  mounted.dispose();
});
