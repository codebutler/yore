import { expect, test } from "bun:test";
import { attachInlineCompletion } from "./inline-completion.ts";
import { recordingEnvironment } from "./test-environment.ts";
import { Input } from "./internal/widgets/input.ts";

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
