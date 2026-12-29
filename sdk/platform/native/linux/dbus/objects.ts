// Reading other programs' D-Bus objects: their properties, and all of a
// service's objects at once.
import type { DBusConnection } from "./connection.ts";
import { Variant, type DBusValue } from "./wire.ts";

/** An interface's properties by name, their types taken off. */
export type Properties = Readonly<Record<string, DBusValue | undefined>>;
/** A service's objects: by path, then by interface. */
export type ManagedObjects = ReadonlyMap<string, Readonly<Record<string, Properties>>>;

/** An `a{sv}` as plain values. */
export function properties(value: DBusValue | undefined): Record<string, DBusValue | undefined> {
  const out: Record<string, DBusValue | undefined> = {};
  if (value instanceof Map)
    for (const [key, held] of value as ReadonlyMap<DBusValue, DBusValue>)
      if (typeof key === "string") out[key] = held instanceof Variant ? held.value : held;
  return out;
}

export const text = (value: DBusValue | undefined) => (typeof value === "string" ? value : "");
export const number = (value: DBusValue | undefined) =>
  typeof value === "number" || typeof value === "bigint" ? Number(value) : 0;
export const list = (value: DBusValue | undefined): readonly DBusValue[] =>
  Array.isArray(value) ? (value as readonly DBusValue[]) : [];

export async function readProperties(
  bus: DBusConnection,
  destination: string,
  path: string,
  iface: string,
): Promise<Properties> {
  const [all] = await bus.call({
    destination,
    path,
    interface: "org.freedesktop.DBus.Properties",
    member: "GetAll",
    signature: "s",
    body: [iface],
  });
  return properties(all);
}

/** The connection that has a name now (`:1.42`); "" when none has. */
export const nameOwner = (bus: DBusConnection, name: string): Promise<string> =>
  bus
    .call({
      destination: "org.freedesktop.DBus",
      path: "/org/freedesktop/DBus",
      interface: "org.freedesktop.DBus",
      member: "GetNameOwner",
      signature: "s",
      body: [name],
    })
    .then(
      ([owner]) => text(owner),
      () => "",
    );

export async function writeProperty(
  bus: DBusConnection,
  destination: string,
  path: string,
  iface: string,
  name: string,
  value: Variant,
): Promise<void> {
  await bus.call({
    destination,
    path,
    interface: "org.freedesktop.DBus.Properties",
    member: "Set",
    signature: "ssv",
    body: [iface, name, value],
  });
}

export function managedObjects(reply: DBusValue | undefined): ManagedObjects {
  const objects = new Map<string, Record<string, Properties>>();
  if (reply instanceof Map)
    for (const [path, interfaces] of reply as ReadonlyMap<DBusValue, DBusValue>) {
      const held: Record<string, Properties> = {};
      if (interfaces instanceof Map)
        for (const [name, values] of interfaces as ReadonlyMap<DBusValue, DBusValue>)
          held[text(name)] = properties(values);
      objects.set(text(path), held);
    }
  return objects;
}

/** Follows every object of a service: `changed` hears them all, now and a
 *  moment after anything about them changes, and null while the service is
 *  not running. Returns the stop. */
export function followObjects(
  bus: DBusConnection,
  service: string,
  root: string,
  changed: (objects: ManagedObjects | null) => void,
  /** How long what changes is gathered before all of it is read again. */
  settleMs = 150,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let reading = false;
  let again = false;
  const read = async () => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    do {
      again = false;
      let objects: ManagedObjects | null = null;
      try {
        const [reply] = await bus.call({
          destination: service,
          path: root,
          interface: "org.freedesktop.DBus.ObjectManager",
          member: "GetManagedObjects",
        });
        objects = managedObjects(reply);
      } catch {
        // Not installed, or gone: its name coming back is heard below.
      }
      if (!stopped) changed(objects);
    } while (again as boolean);
    reading = false;
  };
  const soon = () => {
    timer ??= setTimeout(() => {
      timer = null;
      void read();
    }, settleMs);
  };
  const stops = [
    bus.subscribe(
      {
        sender: service,
        // Every path is under "/".
        ...(root === "/" ? {} : { pathNamespace: root }),
        interface: "org.freedesktop.DBus.Properties",
      },
      soon,
    ),
    bus.subscribe({ sender: service, interface: "org.freedesktop.DBus.ObjectManager" }, soon),
    bus.subscribe(
      {
        sender: "org.freedesktop.DBus",
        interface: "org.freedesktop.DBus",
        member: "NameOwnerChanged",
      },
      (message) => {
        if (message.body?.[0] === service) soon();
      },
    ),
  ];
  void read();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    for (const stop of stops) stop();
  };
}
