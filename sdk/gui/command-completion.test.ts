import { expect, spyOn, test } from "bun:test";
import { Command } from "./commands.ts";
import { Menu, sourceRows } from "./internal/menu-tree.ts";
import { withCommandCompletionOwner } from "./internal/action-completion.ts";
import { recordingEnvironment } from "./test-environment.ts";
import type { Button } from "./internal/widgets/button.ts";

const press = (id: number) => ({
  type: "press" as const,
  id,
  button: 0,
  clientX: 1,
  clientY: 1,
  clickCount: 1,
  bounds: { left: 0, top: 0, right: 10, bottom: 10, width: 10, height: 10 },
  modifiers: { shift: false, alt: false, ctrl: false, meta: false },
});

test("direct command runs remain synchronous and report one exact asynchronous failure", async () => {
  const pending = Promise.withResolvers<undefined>();
  const failure = { operation: "share" };
  const order: string[] = [];
  const command = new Command("share")
    .onRun(() => {
      order.push("first");
      return pending.promise;
    })
    .onRun(() => {
      order.push("second");
      return 42;
    });
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(command.run()).toBe(true);
    expect(order).toEqual(["first", "second"]);
    pending.reject(failure);
    await Bun.sleep(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[command] action rejected:", failure);
  } finally {
    log.mockRestore();
  }
});

test("command menu completion drains every admitted handler and reports through the menu once", async () => {
  const first = Promise.withResolvers<undefined>(),
    second = Promise.withResolvers<undefined>();
  const failure = { save: "failed" };
  const command = new Command("save").onRun(() => first.promise).onRun(() => second.promise);
  const rows = await sourceRows(new Menu().add(command.menuItem()));
  const action = rows[0].action;
  if (!action) throw new Error("Command menu action was not installed");
  let finished = false;
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const completion = Promise.resolve(action()).then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    first.reject(failure);
    await Promise.resolve();
    expect(finished).toBe(false);
    second.resolve(undefined);
    expect(await completion).toBe(failure);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[menu] action rejected:", failure);
  } finally {
    log.mockRestore();
  }
});

test("tool buttons retain their original completion owner when a callback disposes the widget", async () => {
  const host = recordingEnvironment();
  const pending = Promise.withResolvers<undefined>();
  const failure = { share: "unavailable" };
  let button: Button;
  const command = new Command("share").onRun(() => {
    button.dispose();
    return pending.promise;
  });
  button = command.toolButton();
  host.environment.mount(button);
  try {
    host.renderer.emit(press(button.id));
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
    pending.resolve(undefined);
    host.environment.dispose();
  }
});

test("nested command scopes retain both owners and restore scope after synchronous throws", async () => {
  const outer = Promise.withResolvers<undefined>(),
    inner = Promise.withResolvers<undefined>();
  const admittedA: Promise<void>[] = [],
    admittedB: Promise<void>[] = [];
  const ownerA = {
    own: (completion: Promise<void>) => {
      admittedA.push(completion);
    },
  };
  const ownerB = {
    own: (completion: Promise<void>) => {
      admittedB.push(completion);
    },
  };
  let nested = false;
  const command = new Command("nested").onRun(() => {
    if (nested) return inner.promise;
    nested = true;
    try {
      withCommandCompletionOwner(command, ownerB, () => command.run());
    } finally {
      nested = false;
    }
    return outer.promise;
  });
  expect(withCommandCompletionOwner(command, ownerA, () => command.run())).toBe(true);
  expect(admittedA).toHaveLength(1);
  expect(admittedB).toHaveLength(1);
  const failure = new Error("synchronous action failed");
  const pending = Promise.withResolvers<undefined>();
  let failSynchronously = true;
  const throwing = new Command("throwing")
    .onRun(() => pending.promise)
    .onRun(() => {
      if (failSynchronously) throw failure;
    });
  expect(() => {
    withCommandCompletionOwner(throwing, ownerA, () => throwing.run());
  }).toThrow(failure);
  outer.resolve(undefined);
  inner.resolve(undefined);
  const beforeDirectRun = admittedA.length;
  failSynchronously = false;
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(throwing.run()).toBe(true);
    expect(admittedA).toHaveLength(beforeDirectRun);
    pending.reject(failure);
    expect(await Promise.allSettled(admittedA).then((results) => results.at(-1))).toMatchObject({
      status: "rejected",
      reason: failure,
    });
    await Bun.sleep(0);
    expect(log).toHaveBeenCalledTimes(1);
  } finally {
    outer.resolve(undefined);
    inner.resolve(undefined);
    await Promise.allSettled([...admittedA, ...admittedB]);
    log.mockRestore();
  }
});
