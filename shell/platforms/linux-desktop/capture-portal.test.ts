import { expect, test } from "bun:test";
import type {
  DBusConnection,
  DBusInterface,
} from "../../../sdk/platform/native/linux/dbus/connection.ts";
import {
  Variant,
  type DBusMessage,
  type DBusValue,
} from "../../../sdk/platform/native/linux/dbus/wire.ts";
import { capturePortal, type CapturePortalOptions } from "./capture-portal.ts";
import { createPortalSessions } from "./portal-session.ts";
import type { ProgramQuestions } from "./program-questions.ts";

const PORTAL = ":1.2";

type Share = CapturePortalOptions["capture"]["share"];

function setUp(
  options: Partial<CapturePortalOptions["capture"]> = {},
  confirm?: CapturePortalOptions["confirm"],
  questions: ProgramQuestions = { ask: (_program, _signal, question) => question() },
) {
  const served = new Map<string, readonly DBusInterface[]>();
  const told: string[] = [];
  const bus = {
    serve(path: string, interfaces: readonly DBusInterface[]) {
      served.set(path, interfaces);
      return () => served.delete(path);
    },
    subscribe: () => () => {},
    // The portal is whoever calls below.
    call: () => Promise.resolve([PORTAL]),
    emit: (path: string, _iface: string, member: string) => void told.push(`${path} ${member}`),
  } as unknown as DBusConnection;
  const confirmed: unknown[] = [];
  const portal = capturePortal(bus, {
    sessions: createPortalSessions(bus),
    capture: {
      picture: () => Promise.resolve("/home/ada/a b.png"),
      color: () => Promise.resolve([1, 0.5, 0]),
      share: () => Promise.resolve(null),
      ...options,
    },
    nameOf: (app) => app || "Another program",
    questions,
    confirm:
      confirm ??
      (({ signal: _signal, takenAway: _takenAway, ...asked }) => {
        confirmed.push(asked);
        return Promise.resolve(true);
      }),
  });
  served.set("/", portal.interfaces);
  const call = async (
    path: string,
    member: string,
    args: readonly DBusValue[],
    sender = PORTAL,
  ) => {
    for (const each of served.get(path) ?? [])
      if (each.methods?.[member]) return each.methods[member].call(args, { sender } as DBusMessage);
    throw new Error(`No ${member} at ${path}`);
  };
  return { served, told, confirmed, call, portal };
}

const NONE = new Map<string, Variant>();

test("what the user picks is shared, until either side ends it", async () => {
  const asked: Parameters<Share>[0][] = [];
  const { call, served, told } = setUp({
    share(options) {
      asked.push(options);
      return Promise.resolve({
        id: "window:1",
        node: 57,
        kind: "window",
        area: { left: 1.4, top: 2, width: 300, height: 200 },
        place: () => null,
        stop() {},
      });
    },
  });
  expect((await call("/", "CreateSession", ["/r/1", "/s", "meet", NONE]))?.[0]).toBe(0);
  const sources = new Map([
    ["types", new Variant("u", 2)],
    ["cursor_mode", new Variant("u", 2)],
  ]);
  expect((await call("/", "SelectSources", ["/r/2", "/s", "", sources]))?.[0]).toBe(0);
  const [code, results] = (await call("/", "Start", ["/r/3", "/s", "meet", "", NONE])) ?? [];
  expect(code).toBe(0);
  const streams = (results as Map<string, Variant>).get("streams");
  expect(streams?.signature).toBe("a(ua{sv})");
  const [stream] = (streams?.value ?? []) as [number, Map<string, Variant>][];
  const [node, about] = stream ?? [];
  expect(node).toBe(57);
  expect(about?.get("size")?.value).toEqual([300, 200]);
  expect(about?.get("source_type")?.value).toBe(2);
  const program = { app: "meet", name: "meet" };
  expect(asked[0]).toMatchObject({ program, screens: false, windows: true, pointer: true });
  expect(served.has("/r/3")).toBe(false);
  // A session starts once.
  expect((await call("/", "Start", ["/r/4", "/s", "meet", "", NONE]))?.[0]).toBe(2);

  asked[0]?.ended();
  expect(told).toEqual(["/s Closed"]);
  expect(served.has("/s")).toBe(false);
});

test("a session its caller closes ends the share", async () => {
  let signal: AbortSignal | undefined;
  const { call, told } = setUp({
    share(options) {
      signal = options.signal;
      return Promise.resolve(null);
    },
  });
  await call("/", "CreateSession", ["/r/1", "/s", "", NONE]);
  expect((await call("/", "Start", ["/r/2", "/s", "", "", NONE]))?.[0]).toBe(1);
  await call("/s", "Close", []);
  expect(signal?.aborted).toBe(true);
  expect(told).toEqual([]);
});

test("pictures, colours and questions are answered", async () => {
  const { call, confirmed } = setUp();
  const [, picture] = (await call("/", "Screenshot", ["/r/1", "", "", NONE])) ?? [];
  expect((picture as Map<string, Variant>).get("uri")?.value).toBe("file:///home/ada/a%20b.png");
  const [, color] = (await call("/", "PickColor", ["/r/2", "", "", NONE])) ?? [];
  expect((color as Map<string, Variant>).get("color")?.value).toEqual([1, 0.5, 0]);
  const labels = new Map([["grant_label", new Variant("s", "_Share")]]);
  const args = ["/r/3", "", "", "Use the camera?", "Cheese wants it", "", labels];
  expect((await call("/", "AccessDialog", args))?.[0]).toBe(0);
  expect(confirmed).toEqual([
    {
      title: "Use the camera?",
      body: "Cheese wants it",
      agree: "Share",
      refuse: "Don't Allow",
    },
  ]);
});

test("nobody but the portal asks for a program", () => {
  const { call, confirmed, served } = setUp();
  for (const [member, args] of [
    ["CreateSession", ["/r/1", "/s", "meet", NONE]],
    ["Screenshot", ["/r/1", "meet", "", NONE]],
    ["PickColor", ["/r/1", "meet", "", NONE]],
    ["AccessDialog", ["/r/1", "meet", "", "Use the camera?", "", "", NONE]],
  ] as const)
    expect(call("/", member, args, ":1.66")).rejects.toThrow("Only the portal");
  expect(confirmed).toEqual([]);
  expect(served.has("/s")).toBe(false);
});

test("a user who is left alone gave no answer that the portal could keep", () => {
  const { call, confirmed, served } = setUp({}, undefined, { ask: () => Promise.resolve(null) });
  expect(
    call("/", "AccessDialog", ["/r/1", "cheese", "", "Use the camera?", "", "", NONE]),
  ).rejects.toThrow("not asked now");
  expect(confirmed).toEqual([]);
  expect(served.has("/r/1")).toBe(false);
});

test("what goes wrong with a question is no answer that the portal could keep", () => {
  const { call } = setUp({}, undefined, { ask: () => Promise.reject(new Error("a full disk")) });
  expect(
    call("/", "AccessDialog", ["/r/1", "cheese", "", "Use the camera?", "", "", NONE]),
  ).rejects.toThrow("not asked");
});

test("what a visitor takes away is no answer that the portal could keep", () => {
  let gone: AbortSignal | undefined;
  const { call } = setUp({}, ({ signal, takenAway }) => {
    gone = signal;
    takenAway?.();
    return Promise.resolve(false);
  });
  expect(
    call("/", "AccessDialog", ["/r/1", "cheese", "", "Use the camera?", "", "", NONE]),
  ).rejects.toThrow("taken away");
  expect(gone?.aborted).toBe(true);
});

test("the user's own no is one", async () => {
  const { call } = setUp({}, () => Promise.resolve(false));
  const args = ["/r/1", "cheese", "", "Use the camera?", "", "", NONE];
  expect((await call("/", "AccessDialog", args))?.[0]).toBe(1);
});

test("a caller that closes its request takes away what the user is asked", async () => {
  const signals: AbortSignal[] = [];
  /** A question that is taken away never answers. */
  const asks = ({ signal }: { readonly signal: AbortSignal }) => {
    signals.push(signal);
    return new Promise<never>(() => {});
  };
  const { call, served } = setUp({ picture: asks, color: asks }, asks);
  for (const [member, args] of [
    ["Screenshot", ["/r/1", "", "", NONE]],
    ["PickColor", ["/r/1", "", "", NONE]],
  ] as const) {
    const answer = call("/", member, args);
    await Bun.sleep(0);
    await call("/r/1", "Close", []);
    expect(signals.at(-1)?.aborted).toBe(true);
    expect((await Promise.race([answer, Bun.sleep(500)]))?.[0]).toBe(1);
    expect(served.has("/r/1")).toBe(false);
  }
  // The portal would keep an answer to this one as the user's.
  const answer = call("/", "AccessDialog", ["/r/1", "", "", "Use the camera?", "", "", NONE]);
  const failure = Promise.resolve(answer).then(
    () => "",
    (error: unknown) => String(error),
  );
  await Bun.sleep(0);
  await call("/r/1", "Close", []);
  expect(signals.at(-1)?.aborted).toBe(true);
  expect(await failure).toContain("taken back");
  expect(served.has("/r/1")).toBe(false);
});
