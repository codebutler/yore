import { expect, test } from "bun:test";
import { afterTask } from "./after-task.ts";

test("runs after the current task and its microtasks, in order", async () => {
  const order: string[] = [];
  const ran = new Promise<void>((resolve) => {
    afterTask(() => order.push("first"));
    afterTask(() => {
      order.push("second");
      resolve();
    });
  });
  queueMicrotask(() => order.push("microtask"));
  order.push("task");
  await ran;
  expect(order).toEqual(["task", "microtask", "first", "second"]);
});

test("does not keep a finished process running", async () => {
  const module = new URL("./after-task.ts", import.meta.url).href;
  const script = `
    const { afterTask } = await import(${JSON.stringify(module)});
    await new Promise((resolve) => { setTimeout(resolve, 50); afterTask(() => {}); });
  `;
  const child = Bun.spawn([process.execPath, "--eval", script]);
  const watchdog = setTimeout(() => {
    child.kill();
  }, 4000);
  await child.exited;
  clearTimeout(watchdog);
  expect(child.exitCode).toBe(0);
});
