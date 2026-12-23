import { expect, test } from "bun:test";
import { attachInlineCompletion } from "./inline-completion.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { Input } from "./internal/widgets/input.ts";
import { TextArea } from "./internal/widgets/text-area.ts";

test("completion blur jobs belong to their environment and cancel on refocus or disposal", () => {
  const a = recordingEnvironment();
  const b = recordingEnvironment();
  const input = new Input();
  const detach = attachInlineCompletion(input, { trigger: "@", getCandidates: () => [] });
  a.environment.mount(input);
  a.scheduler.flush();
  const focus = (focused: boolean) => a.renderer.emit({ type: "focus", id: input.id, focused });
  try {
    focus(false);
    expect(a.scheduler.pending).toBe(1);
    expect(b.scheduler.pending).toBe(0);
    a.scheduler.advance(149);
    expect(a.scheduler.pending).toBe(1);
    focus(true);
    expect(a.scheduler.pending).toBe(0);
    focus(false);
    focus(false);
    expect(a.scheduler.pending).toBe(1);
    a.scheduler.advance(150);
    expect(a.scheduler.pending).toBe(0);
    focus(false);
    detach();
    expect(a.scheduler.pending).toBe(0);
    focus(false);
    expect(a.scheduler.pending).toBe(0);
  } finally {
    a.environment.dispose();
    b.environment.dispose();
  }
});

test("disposing a completion owner cancels its pending dismissal without explicit detach", () => {
  const host = recordingEnvironment();
  const input = new Input();
  attachInlineCompletion(input, { trigger: "@", getCandidates: () => [] });
  host.environment.mount(input);
  host.scheduler.flush();
  host.renderer.emit({ type: "focus", id: input.id, focused: false });
  expect(host.scheduler.pending).toBe(1);
  input.dispose();
  expect(host.scheduler.pending).toBe(0);
  expect(host.environment.mountedRoots).toBe(0);
  host.environment.dispose();
});

test("a TextArea offers its completions after the trigger", () => {
  const host = recordingEnvironment();
  const area = new TextArea().completions(["ada", "adele", "grace"]);
  host.environment.mount(area);
  host.scheduler.flush();
  // What the completion asks a renderer: where the caret is (after what was
  // typed) and where things are.
  let caret = 0;
  const { renderer } = host;
  // The field's tree: an open list is mounted in one of its own.
  const tree = renderer.mounts[0];
  const record = renderer.command.bind(renderer);
  renderer.command = (tree, command) => {
    record(tree, command);
    if (command.type === "read-text-selection")
      return {
        type: "text-selection",
        selection: { start: caret, end: caret, direction: "none" },
      };
    if (command.type === "measure")
      return {
        type: "rect",
        rect: { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 },
      };
    return { type: "none" };
  };
  const type = (value: string) => {
    caret = value.length;
    renderer.emit({ type: "input", id: area.id, value }, tree);
    host.scheduler.flush();
  };
  try {
    type("hi @ad");
    expect(host.environment.mountedRoots).toBe(2);
    type("hi @adx");
    expect(host.environment.mountedRoots).toBe(1);
    area.completionTrigger("#");
    type("hi @ad");
    expect(host.environment.mountedRoots).toBe(1);
    type("hi #gr");
    expect(host.environment.mountedRoots).toBe(2);
  } finally {
    host.environment.dispose();
  }
});
