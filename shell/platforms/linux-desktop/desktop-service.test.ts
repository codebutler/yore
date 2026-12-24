import { expect, test } from "bun:test";
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import { createNoticeLog } from "./notice-log.ts";
import { serveDesktop, trackTokens } from "./desktop-service.ts";

async function desktop(focused: number) {
  let served: readonly DBusInterface[] = [];
  const raised: number[] = [];
  let runs = 0;
  const said: unknown[] = [];
  const forgotten: number[] = [];
  const kept: string[] = [];
  const asking: string[] = [];
  const inactive: unknown[] = [];
  let gone = (_name: string) => {};
  const bus = {
    call: ({ body }: { body?: readonly unknown[] }) =>
      Promise.resolve([Number(String(body?.[0]).slice(3))]),
    serve: (_path: string, interfaces: readonly DBusInterface[]) => {
      served = interfaces;
      return () => {};
    },
    emit: (_path: string, _interface: string, member: string, answer: { body: unknown }) =>
      void said.push([member, answer.body]),
    subscribe: (_match: unknown, heard: (signal: { body: unknown[] }) => void) => {
      gone = (name) => {
        heard({ body: [name, name, ""] });
      };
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
      askingPermission(pid) {
        asking.push(`${String(pid)} asks`);
        return () => void asking.push(`${String(pid)} is done`);
      },
      opensInactive: (pid, title) => void inactive.push([pid, title]),
      programs: () => ["text", "firefox", "text"],
      run: () => void runs++,
      forgetCopied: (ms) => void forgotten.push(ms),
      group(_pid, _title, _place, covered) {
        covered("bottom");
        covered(null);
      },
    },
    {
      lock: () => {},
      playSaver: () => false,
      holders: () => [{ who: "Films", why: "Playing" }],
      onHolders: () => () => {},
    },
    {
      notices: createNoticeLog(),
      restart: () => {},
      popupRoom: () => ({ width: 1440, height: 871.5 }),
      visits: {
        claim: (secret) => secret === "said on the line",
        trusts: (_bus, sender) => Promise.resolve(sender === ":1.5"),
      },
      keepPrivate() {
        kept.push("kept");
        return () => void kept.push("let go");
      },
    },
  );
  const call = (member: string, pid: number, ...args: unknown[]) =>
    Promise.resolve(
      served[0]?.methods?.[member]?.call(args, { sender: `:1.${String(pid)}` } as never),
    );
  return {
    call,
    kept,
    gone: (name: string) => {
      gone(name);
    },
    raised,
    said,
    forgotten,
    asking,
    inactive,
    runs: () => runs,
  };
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

test("only the program the user is in passes its Run key on", async () => {
  const it = await desktop(7);
  await it.call("Run", 8);
  expect(it.runs()).toBe(0);
  await it.call("Run", 7);
  expect(it.runs()).toBe(1);
});

test("the desktop's own program is nobody's to speak for", async () => {
  const it = await desktop(0);
  expect(await it.call("ActivationToken", 0)).toEqual([""]);
});

test("the programs with a window are each named once", async () => {
  const it = await desktop(0);
  expect(await it.call("Programs", 5)).toEqual([["text", "firefox"]]);
});

test("a program hears which edge of its grouped window another draws", async () => {
  const it = await desktop(0);
  await it.call("GroupWindow", 5, "List", "List", "amp", false, "Amp", "bottom", "start", false);
  expect(it.said).toEqual([
    ["EdgeCovered", [5, "List", "bottom"]],
    ["EdgeCovered", [5, "List", ""]],
  ]);
});

test("the Power panel learns who keeps the screen on", async () => {
  const it = await desktop(7);
  expect(await it.call("ScreenHolders", 8)).toEqual([[["Films", "Playing"]]]);
});

test("only the program the user is in has its copy forgotten, and not after hours", async () => {
  const it = await desktop(7);
  expect(await it.call("ForgetCopied", 8, 45)).toEqual([false]);
  expect(await it.call("ForgetCopied", 7, 45)).toEqual([true]);
  await it.call("ForgetCopied", 7, 86_400);
  expect(it.forgotten).toEqual([45_000, 600_000]);
});

test("only YoreNet's own process may say it is the one at the visit's line", async () => {
  const it = await desktop(7);
  expect(await it.call("ClaimVisit", 5, "said on the line")).toEqual([true]);
  expect(await it.call("ClaimVisit", 5, "made up")).toEqual([false]);
  expect(await it.call("ClaimVisit", 7, "said on the line")).toEqual([false]);
});

test("a program's question is known before it shows, once, and until it is gone", async () => {
  const it = await desktop(7);
  await it.call("AskPermission", 7, true);
  await it.call("AskPermission", 7, true);
  expect(it.asking).toEqual(["7 asks"]);
  it.gone(":1.8");
  await it.call("AskPermission", 7, false);
  await it.call("AskPermission", 7, false);
  expect(it.asking).toEqual(["7 asks", "7 is done"]);
  await it.call("AskPermission", 8, true);
  it.gone(":1.8");
  expect(it.asking.slice(2)).toEqual(["8 asks", "8 is done"]);
});

test("a program says of its own next window that it comes by itself", async () => {
  const it = await desktop(7);
  await it.call("OpenInactive", 8, "Copying Files");
  expect(it.inactive).toEqual([[8, "Copying Files"]]);
});

test("a program keeps visitors from its secret until it says so, or is gone", async () => {
  const it = await desktop(7);
  await it.call("KeepPrivate", 7, true, false);
  await it.call("KeepPrivate", 7, true, false);
  it.gone(":1.8");
  expect(it.kept).toEqual(["kept"]);
  await it.call("KeepPrivate", 7, false, false);
  await it.call("KeepPrivate", 7, false, false);
  expect(it.kept).toEqual(["kept", "let go"]);
  await it.call("KeepPrivate", 7, true, false);
  it.gone(":1.7");
  expect(it.kept).toEqual(["kept", "let go", "kept", "let go"]);
});

test("a program is told how large a menu may be, in whole points", async () => {
  const it = await desktop(7);
  expect(await it.call("PopupRoom", 8)).toEqual([1440, 871]);
});
