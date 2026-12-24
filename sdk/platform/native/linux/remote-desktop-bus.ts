// Remote Desktop as Settings has it on Linux: `yore-netd` serves it, and what
// is set there is set here, over the session bus. Only Yore's own programs
// read it or change it: it names who was let in.
import type { DBusConnection } from "./dbus/connection.ts";
import type { DBusValue } from "./dbus/wire.ts";
import { number, text } from "./dbus/objects.ts";
import { isYoreProgram } from "./scripting-bus.ts";
import { YORENET_BUS_NAME } from "./yorenet-bus.ts";

const PATH = "/computer/yore/RemoteDesktop";
const INTERFACE = "computer.yore.RemoteDesktop";
const DBUS = "org.freedesktop.DBus";

/** Someone the user let in, or keeps out, for good. */
export interface KnownVisitor {
  readonly pubkey: string;
  readonly name: string;
}

export interface RemoteDesktopServiceState {
  readonly enabled: boolean;
  /** As `remoteDesktopAvailability` has it. */
  readonly availability: string;
  readonly maxViewers: number;
  /** As `ClipboardSyncMode` has it. */
  readonly clipboard: string;
  readonly trusted: readonly (KnownVisitor & { readonly grants: readonly string[] })[];
  readonly blocked: readonly KnownVisitor[];
  readonly sessions: readonly {
    readonly sid: string;
    readonly peer: string;
    readonly name: string;
    readonly pubkey: string;
    readonly control: boolean;
  }[];
}

/** What of it can be set. Each says whether it was done: while somebody
 *  controls the desktop from afar nothing is that lets more people in, for it
 *  could be them that asks. */
export interface RemoteDesktopService {
  read(): RemoteDesktopServiceState;
  setEnabled(on: boolean): boolean;
  setMaxViewers(count: number): boolean;
  setClipboard(mode: string): boolean;
  forget(pubkey: string): boolean;
  invite(): Promise<string>;
  /** Ends a visit; every one without a `sid`. */
  stop(sid?: string): void;
}

export function serveRemoteDesktop(
  bus: DBusConnection,
  service: RemoteDesktopService,
  trusts: (bus: DBusConnection, sender: string | undefined) => Promise<boolean> = isYoreProgram,
): { readonly changed: () => void; readonly stop: () => void } {
  const method = (
    takes: string,
    gives: string,
    call: (args: readonly DBusValue[]) => DBusValue | undefined | Promise<DBusValue>,
  ) => ({
    in: takes,
    out: gives,
    call: async (args: readonly DBusValue[], { sender }: { readonly sender?: string }) => {
      if (!(await trusts(bus, sender))) throw new Error("This program may not ask that");
      const answer = await call(args);
      return answer === undefined ? undefined : [answer];
    },
  });
  const stop = bus.serve(PATH, [
    {
      name: INTERFACE,
      methods: {
        Read: method("", "s", () => JSON.stringify(service.read())),
        SetEnabled: method("b", "b", ([on]) => service.setEnabled(on === true)),
        SetMaxViewers: method("u", "b", ([count]) => service.setMaxViewers(number(count))),
        SetClipboard: method("s", "b", ([mode]) => service.setClipboard(text(mode))),
        Forget: method("s", "b", ([pubkey]) => service.forget(text(pubkey))),
        Invite: method("", "s", () => service.invite()),
        Stop: method("s", "", ([sid]) => {
          service.stop(text(sid) || undefined);
          return undefined;
        }),
      },
      signals: { Changed: "" },
    },
  ]);
  return {
    changed() {
      bus.emit(PATH, INTERFACE, "Changed");
    },
    stop,
  };
}

/** The service as a program of Yore's sees it. */
export interface RemoteDesktopClient {
  /** Null until it answered, and while it does not run. */
  read(): RemoteDesktopServiceState | null;
  subscribe(listener: () => void): () => void;
  setEnabled(on: boolean): Promise<boolean>;
  setMaxViewers(count: number): Promise<boolean>;
  setClipboard(mode: string): Promise<boolean>;
  forget(pubkey: string): Promise<boolean>;
  invite(): Promise<string>;
  stop(sid?: string): Promise<void>;
}

/** Asked by the first that reads it; `yore-netd` is started by the bus when
 *  it does not run. */
export function linuxRemoteDesktop(connection: () => Promise<DBusConnection>): RemoteDesktopClient {
  const listeners = new Set<() => void>();
  let held: RemoteDesktopServiceState | null = null;
  let opened: Promise<DBusConnection> | null = null;
  let asked = 0;
  const hear = (state: RemoteDesktopServiceState | null) => {
    held = state;
    for (const listener of Array.from(listeners)) listener();
  };
  const call = async (member: string, signature = "", body: readonly DBusValue[] = []) => {
    const bus = await open();
    const [answer] = await bus.call({
      destination: YORENET_BUS_NAME,
      path: PATH,
      interface: INTERFACE,
      member,
      signature,
      body,
    });
    return answer;
  };
  const refresh = () => {
    const mine = ++asked;
    call("Read").then(
      (answer) => {
        // Only the last question's answer is news.
        if (mine === asked) hear(JSON.parse(text(answer)) as RemoteDesktopServiceState);
      },
      (error: unknown) => {
        console.warn("[remote-desktop] the service cannot be reached:", String(error));
        if (mine === asked) hear(null);
      },
    );
  };
  const open = () =>
    (opened ??= connection().then((bus) => {
      bus.subscribe(
        { sender: YORENET_BUS_NAME, path: PATH, interface: INTERFACE, member: "Changed" },
        refresh,
      );
      bus.subscribe({ sender: DBUS, interface: DBUS, member: "NameOwnerChanged" }, (message) => {
        if (message.body?.[0] !== YORENET_BUS_NAME) return;
        if (message.body[2]) refresh();
        else {
          asked++;
          hear(null);
        }
      });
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
    setEnabled: async (on) => (await call("SetEnabled", "b", [on])) === true,
    setMaxViewers: async (count) => (await call("SetMaxViewers", "u", [count])) === true,
    setClipboard: async (mode) => (await call("SetClipboard", "s", [mode])) === true,
    forget: async (pubkey) => (await call("Forget", "s", [pubkey])) === true,
    invite: async () => text(await call("Invite")),
    async stop(sid) {
      await call("Stop", "s", [sid ?? ""]);
    },
  };
}
