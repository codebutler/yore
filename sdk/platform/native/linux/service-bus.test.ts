import { expect, test } from "bun:test";
import { YoreError } from "../../../std/errors.ts";
import { createMemoryBus } from "./dbus/memory-bus.ts";
import { serveOnBus, serviceOnBus } from "./service-bus.ts";
import { YORENET_BUS_NAME } from "./yorenet-bus.ts";

const until = async (done: () => boolean) => {
  for (let tries = 0; !done() && tries < 200; tries++) await Bun.sleep(5);
};

async function served(trusted = true) {
  const buses = createMemoryBus();
  const bus = buses.connect();
  await bus.own(YORENET_BUS_NAME);
  let state = { count: 1 };
  const server = serveOnBus(
    bus,
    "Test",
    {
      read: () => state,
      calls: {
        add: (more: unknown) => state.count + Number(more),
        nothing: () => {},
        refuse: () => {
          throw new YoreError("The folder is taken", "EEXIST");
        },
      },
    },
    () => Promise.resolve(trusted),
  );
  const client = serviceOnBus<{ count: number }>(() => Promise.resolve(buses.connect()), "Test");
  return {
    client,
    server,
    set(count: number) {
      state = { count };
      server.changed();
    },
  };
}

test("a program reads a service's state, and hears that it is another", async () => {
  const { client, set } = await served();
  const heard: (number | undefined)[] = [];
  client.subscribe(() => heard.push(client.read()?.count));
  await until(() => client.read() !== null);
  expect(client.read()).toEqual({ count: 1 });
  // Much news at once is one.
  set(2);
  set(3);
  await until(() => client.read()?.count === 3);
  expect(heard.at(-1)).toBe(3);
  expect(heard).not.toContain(2);
});

test("it asks for what the service does, and gets its errors with their codes", async () => {
  const { client } = await served();
  expect(await client.ask<number>("add", 4)).toBe(5);
  expect(await client.ask("nothing")).toBeUndefined();
  await expect(client.ask("refuse")).rejects.toMatchObject({
    message: "The folder is taken",
    code: "EEXIST",
  });
  // Only what is offered, and nothing every object has.
  for (const member of ["other", "toString", "constructor"])
    await expect(client.ask(member)).rejects.toThrow("Test has no");
});

test("a program that is not Yore's learns nothing", async () => {
  const { client } = await served(false);
  await expect(client.ask("add", 1)).rejects.toThrow();
  client.read();
  await Bun.sleep(20);
  expect(client.read()).toBeNull();
});
