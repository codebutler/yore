import { expect, test } from "bun:test";
import { recordingEnvironment } from "../../test-environment.ts";
import { Box } from "./box.ts";
import { Input } from "./input.ts";

test("detached autofocus waits without polling and runs once after attachment", async () => {
  const host = recordingEnvironment();
  const input = new Input().value("hello").autofocus();
  await Promise.resolve();
  expect(host.scheduler.pending).toBe(0);
  expect(host.renderer.commands).toHaveLength(0);
  const root = new Box();
  host.environment.mount(root);
  root.append(input);
  host.scheduler.flush();
  expect(host.renderer.commands.map((command) => command.type)).toEqual([
    "focus",
    "set-text-selection",
  ]);
  root.remove(input);
  root.append(input);
  host.scheduler.flush();
  expect(host.renderer.commands).toHaveLength(2);
  host.environment.dispose();
});

test("pending selection follows the new environment and disposal cancels it", () => {
  const a = recordingEnvironment();
  const b = recordingEnvironment();
  const input = new Input().value("hello").selectAll();
  const rootA = new Box().append(input);
  const rootB = new Box();
  a.environment.mount(rootA);
  b.environment.mount(rootB);
  rootB.append(input);
  a.scheduler.flush();
  expect(a.renderer.commands).toHaveLength(0);
  b.scheduler.flush();
  expect(b.renderer.commands.map((command) => command.type)).toEqual([
    "focus",
    "set-text-selection",
  ]);
  input.autofocus();
  input.dispose();
  b.scheduler.flush();
  expect(b.renderer.commands).toHaveLength(2);
  a.environment.dispose();
  b.environment.dispose();
});
