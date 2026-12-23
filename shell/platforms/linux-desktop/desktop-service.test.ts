import { expect, test } from "bun:test";
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { serveDesktop, trackTokens } from "./desktop-service.ts";

async function desktop(focused: number) {
  let served: readonly DBusInterface[] = [];
  const raised: number[] = [];
  const bus = {
    call: ({ body }: { body?: readonly unknown[] }) =>
      Promise.resolve([Number(String(body?.[0]).slice(3))]),
    serve: (_path: string, interfaces: readonly DBusInterface[]) => {
      served = interfaces;
      return () => {};
    },
    own: () => Promise.resolve(true),
    disown: () => {},
  } as unknown as DBusConnection;
  let made = 0;
  const tokens = trackTokens(() => `t${String(++made)}`);
  await serveDesktop(
    bus,
    {
      tokens,
      activationToken: () => tokens.make(),
      focusedPid: () => focused,
      raise: (pid) => void raised.push(pid),
      programs: () => ["text", "firefox", "text"],
    },
    { lock: () => {}, playSaver: () => false },
    () => void restarts++,
  );
  const call = (member: string, pid: number, ...args: string[]) =>
    Promise.resolve(
      served[0]?.methods?.[member]?.call(args, { sender: `:1.${String(pid)}` } as never),
    );
  return { call, raised };
}

test("only the program the user is in may pass the focus on, and once", async () => {
  const it = await desktop(7);
  expect(await it.call("ActivationToken", 8)).toEqual([""]);
  expect(await it.call("ActivationToken", 7)).toEqual(["t1"]);
  await it.call("Raise", 9, "made up");
  expect(it.raised).toEqual([]);
  await it.call("Raise", 9, "t1");
  await it.call("Raise", 10, "t1");
  expect(it.raised).toEqual([9]);
});

test("the desktop's own program is nobody's to speak for", async () => {
  const it = await desktop(0);
  expect(await it.call("ActivationToken", 0)).toEqual([""]);
});

test("the programs with a window are each named once", async () => {
  const it = await desktop(0);
  expect(await it.call("Programs", 5)).toEqual([["text", "firefox"]]);
});
