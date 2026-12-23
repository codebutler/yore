// A service of `yore-netd` on the session bus, for Yore's own programs only: a
// state they read, and what they can ask. Both are JSON, as between an app's
// worker and the desktop, so a service needs no wire of its own.
import { YoreError } from "../../../std/errors.ts";
import type { DBusConnection } from "./dbus/connection.ts";
import type { DBusValue } from "./dbus/wire.ts";
import { text } from "./dbus/objects.ts";
import { isYoreProgram } from "./scripting-bus.ts";
import { YORENET_BUS_NAME } from "./yorenet-bus.ts";

const DBUS = "org.freedesktop.DBus";
/** News is gathered this long before it is told. */
const TELL_MS = 200;

const pathOf = (service: string) => `/computer/yore/${service}`;
const interfaceOf = (service: string) => `computer.yore.${service}`;

/** What a service can be asked, each with the arguments it was given. They
 *  come from another program: what is not as it should be is refused. */
export type ServiceCalls = Readonly<Record<string, (...args: never[]) => unknown>>;

interface Answer {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly code?: string;
  readonly message?: string;
}

const failure = (error: unknown): Answer => {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return {
    ok: false,
    message: typeof message === "string" ? message : String(error),
    ...(typeof code === "string" ? { code } : {}),
  };
};

/** Serves `service` until stopped; `changed` says that its state is another. */
export function serveOnBus(
  bus: DBusConnection,
  service: string,
  { read, calls }: { readonly read: () => unknown; readonly calls: ServiceCalls },
  /** Whether a caller may ask at all (tests run no Yore). */
  trusts: (bus: DBusConnection, sender: string | undefined) => Promise<boolean> = isYoreProgram,
): { readonly changed: () => void; readonly stop: () => void } {
  const guarded =
    (answer: (args: readonly DBusValue[]) => string | Promise<string>) =>
    async (args: readonly DBusValue[], { sender }: { readonly sender?: string }) => {
      if (!(await trusts(bus, sender))) throw new Error("This program may not ask that");
      return [await answer(args)];
    };
  const ask = async ([member, given]: readonly DBusValue[]): Promise<Answer> => {
    try {
      const name = text(member);
      const call = Object.hasOwn(calls, name) ? calls[name] : undefined;
      const args: unknown = JSON.parse(text(given));
      if (!call || !Array.isArray(args)) throw new Error(`${service} has no "${name}"`);
      return { ok: true, value: await call(...(args as never[])) };
    } catch (error) {
      return failure(error);
    }
  };
  const stop = bus.serve(pathOf(service), [
    {
      name: interfaceOf(service),
      methods: {
        Read: { in: "", out: "s", call: guarded(() => JSON.stringify(read())) },
        Ask: { in: "ss", out: "s", call: guarded(async (args) => JSON.stringify(await ask(args))) },
      },
      signals: { Changed: "" },
    },
  ]);
  let soon: ReturnType<typeof setTimeout> | null = null;
  const tell = () => {
    soon = null;
    bus.emit(pathOf(service), interfaceOf(service), "Changed");
  };
  // Who asked before it was served has no answer.
  tell();
  return {
    changed() {
      soon ??= setTimeout(tell, TELL_MS);
    },
    stop() {
      if (soon) clearTimeout(soon);
      stop();
    },
  };
}

/** The service as another program sees it. */
export interface BusService<State> {
  /** Null until it answered, and while it does not run. */
  read(): State | null;
  subscribe(listener: () => void): () => void;
  ask<Value>(member: string, ...args: readonly unknown[]): Promise<Value>;
  dispose(): void;
}

/** Asked by the first that reads it; the bus starts `yore-netd` when it does
 *  not run. */
export function serviceOnBus<State>(
  connection: () => Promise<DBusConnection>,
  service: string,
): BusService<State> {
  const listeners = new Set<() => void>();
  let held: State | null = null;
  let opened: Promise<DBusConnection> | null = null;
  let stops: (() => void)[] = [];
  let asked = 0;
  const hear = (state: State | null) => {
    held = state;
    for (const listener of Array.from(listeners)) listener();
  };
  const call = async (member: string, signature = "", body: readonly DBusValue[] = []) => {
    const bus = await open();
    const [answer] = await bus.call({
      destination: YORENET_BUS_NAME,
      path: pathOf(service),
      interface: interfaceOf(service),
      member,
      signature,
      body,
      // Some of it waits for other computers.
      timeout: 120_000,
    });
    return JSON.parse(text(answer)) as unknown;
  };
  const refresh = () => {
    const mine = ++asked;
    call("Read").then(
      (state) => {
        // Only the last question's answer is news.
        if (mine === asked) hear(state as State);
      },
      (error: unknown) => {
        console.warn(`[yorenet] ${service} cannot be reached:`, String(error));
        if (mine === asked) hear(null);
      },
    );
  };
  const open = () =>
    (opened ??= connection().then((bus) => {
      stops = [
        bus.subscribe(
          {
            sender: YORENET_BUS_NAME,
            path: pathOf(service),
            interface: interfaceOf(service),
            member: "Changed",
          },
          refresh,
        ),
        bus.subscribe({ sender: DBUS, interface: DBUS, member: "NameOwnerChanged" }, (message) => {
          if (message.body?.[0] !== YORENET_BUS_NAME || message.body[2]) return;
          asked++;
          hear(null);
        }),
      ];
      return bus;
    }));
  let begun = false;
  const begin = () => {
    if (begun) return;
    begun = true;
    refresh();
  };
  return {
    read() {
      begin();
      return held;
    },
    subscribe(listener) {
      listeners.add(listener);
      begin();
      return () => {
        listeners.delete(listener);
      };
    },
    async ask<Value>(member: string, ...args: readonly unknown[]) {
      const answer = (await call("Ask", "ss", [member, JSON.stringify(args)])) as Answer;
      if (answer.ok) return answer.value as Value;
      const message = answer.message ?? `${service} did not do it`;
      throw answer.code ? new YoreError(message, answer.code) : new Error(message);
    },
    dispose() {
      listeners.clear();
      for (const stop of stops) stop();
    },
  };
}
