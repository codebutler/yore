// A D-Bus in this process, for tests: programs that call, answer and signal
// each other as on a real one. Everything goes through the wire's own bytes,
// so a value that does not fit its signature fails here too.
import {
  DBusError,
  type DBusConnection,
  type DBusInterface,
  type DBusMatch,
} from "./connection.ts";
import { text } from "./objects.ts";
import {
  decodeMessage,
  encodeMessage,
  MESSAGE,
  Variant,
  type DBusMessage,
  type DBusValue,
} from "./wire.ts";

const BUS = "org.freedesktop.DBus";

/** `body` as the other side reads it. */
function carried(message: Omit<DBusMessage, "serial">): DBusMessage {
  return decodeMessage(encodeMessage({ ...message, serial: 1 }));
}

export function createMemoryBus(): { connect(): DBusConnection } {
  const owners = new Map<string, string>();
  const objects = new Map<string, Map<string, readonly DBusInterface[]>>();
  const subscriptions = new Set<{
    readonly match: DBusMatch;
    readonly hear: (message: DBusMessage) => void;
    readonly by: string;
  }>();
  let programs = 0;
  const ownerOf = (name: string) => (name.startsWith(":") ? name : owners.get(name));

  const signal = (sender: string, message: Omit<DBusMessage, "serial" | "type">) => {
    const heard = carried({ ...message, sender, type: MESSAGE.signal });
    for (const { match, hear, by } of subscriptions)
      if (
        (heard.destination ?? by) === by &&
        match.interface === heard.interface &&
        (match.member === undefined || match.member === heard.member) &&
        (match.path === undefined || match.path === heard.path) &&
        (match.pathNamespace === undefined ||
          heard.path === match.pathNamespace ||
          heard.path?.startsWith(`${match.pathNamespace}/`)) &&
        (match.sender === undefined || match.sender === sender || ownerOf(match.sender) === sender)
      )
        queueMicrotask(() => {
          hear(heard);
        });
  };

  const answer = async (message: DBusMessage, to: string) => {
    const { path = "/", member = "", body = [] } = message;
    const interfaces = objects.get(to)?.get(path);
    if (!interfaces) throw new DBusError(`${BUS}.Error.UnknownObject`, `No ${path}`);
    if (message.interface === `${BUS}.Properties`) {
      const found = interfaces.find(({ name }) => name === body[0])?.properties;
      if (!found) throw new DBusError(`${BUS}.Error.UnknownInterface`, text(body[0]));
      if (member === "GetAll")
        return {
          signature: "a{sv}",
          body: [
            new Map(
              Object.entries(found).map(([key, each]) => [
                key,
                new Variant(each.signature, each.read()),
              ]),
            ),
          ],
        };
      const property = found[text(body[1])];
      if (!property) throw new DBusError(`${BUS}.Error.UnknownProperty`, text(body[1]));
      if (member === "Get")
        return { signature: "v", body: [new Variant(property.signature, property.read())] };
      if (!property.write) throw new DBusError(`${BUS}.Error.PropertyReadOnly`, text(body[1]));
      property.write((body[2] as Variant).value);
      return { signature: "", body: [] };
    }
    const method = interfaces.find(({ name }) => name === message.interface)?.methods?.[member];
    if (!method) throw new DBusError(`${BUS}.Error.UnknownMethod`, `No ${member} at ${path}`);
    if ((message.signature ?? "") !== method.in)
      throw new DBusError(`${BUS}.Error.InvalidArgs`, `${member} takes ${method.in}`);
    return { signature: method.out, body: (await method.call(body, message)) ?? [] };
  };

  return {
    connect() {
      const name = `:1.${String(++programs)}`;
      objects.set(name, new Map());
      const changed = (wanted: string, before: string, after: string) => {
        signal(BUS, {
          path: "/org/freedesktop/DBus",
          interface: BUS,
          member: "NameOwnerChanged",
          signature: "sss",
          body: [wanted, before, after],
        });
      };
      const disown = (wanted: string) => {
        if (owners.get(wanted) !== name) return;
        owners.delete(wanted);
        changed(wanted, name, "");
      };
      const mine = new Set<() => void>();
      return {
        name,
        async call({ destination, timeout: _timeout, interactive: _interactive, ...asked }) {
          if (destination === BUS && asked.member === "GetNameOwner") {
            const owner = ownerOf(text(asked.body?.[0]));
            if (!owner) throw new DBusError(`${BUS}.Error.NameHasNoOwner`, "Nobody has it");
            return [owner];
          }
          const to = ownerOf(destination);
          if (!to || !objects.has(to))
            throw new DBusError(`${BUS}.Error.ServiceUnknown`, `No ${destination}`);
          const message = carried({ ...asked, destination, sender: name, type: MESSAGE.call });
          await Promise.resolve();
          const given = await answer(message, to);
          return carried({ ...given, type: MESSAGE.reply, replySerial: 1 }).body ?? [];
        },
        subscribe(match, hear) {
          const entry = { match, hear, by: name };
          subscriptions.add(entry);
          const stop = () => {
            subscriptions.delete(entry);
            mine.delete(stop);
          };
          mine.add(stop);
          return stop;
        },
        emit(path, iface, member, body = { signature: "", body: [] }, to) {
          const whom = to === undefined ? {} : { destination: to };
          signal(name, { path, interface: iface, member, ...whom, ...body });
        },
        serve(path, interfaces) {
          const own = objects.get(name);
          if (own?.has(path)) throw new Error(`${path} is already served`);
          own?.set(path, interfaces);
          return () => {
            own?.delete(path);
          };
        },
        own(wanted) {
          if (owners.has(wanted)) return Promise.resolve(owners.get(wanted) === name);
          owners.set(wanted, name);
          changed(wanted, "", name);
          return Promise.resolve(true);
        },
        disown,
        onLost() {},
        close() {
          for (const [wanted, owner] of owners) if (owner === name) disown(wanted);
          for (const stop of mine) stop();
          objects.delete(name);
        },
      };
    },
  };
}

type Typed = readonly [signature: string, value: DBusValue];

/** A service whose objects others read whole (`GetManagedObjects`), as a test
 *  sets them. */
export function serveManaged(bus: DBusConnection, root: string) {
  const objects = new Map<string, Map<string, Map<string, Typed>>>();
  const stops = new Map<string, () => void>();
  const variants = (held: ReadonlyMap<string, Typed>) =>
    new Map([...held].map(([key, [signature, value]]) => [key, new Variant(signature, value)]));
  const changed = (path: string, iface: string, key: string) => {
    const typed = objects.get(path)?.get(iface)?.get(key);
    bus.emit(path, `${BUS}.Properties`, "PropertiesChanged", {
      signature: "sa{sv}as",
      body: [iface, typed ? variants(new Map([[key, typed]])) : new Map(), typed ? [] : [key]],
    });
  };
  bus.serve(root, [
    {
      name: `${BUS}.ObjectManager`,
      methods: {
        GetManagedObjects: {
          in: "",
          out: "a{oa{sa{sv}}}",
          call: () => [
            new Map(
              [...objects].map(([path, held]) => [
                path,
                new Map([...held].map(([iface, values]) => [iface, variants(values)])),
              ]),
            ),
          ],
        },
      },
    },
  ]);
  return {
    /** Adds an object: its interfaces' properties, and the methods they have.
     *  A property is written as it is by a client that sets it. */
    add(
      path: string,
      interfaces: Readonly<Record<string, Readonly<Record<string, Typed>>>>,
      methods: Readonly<Record<string, NonNullable<DBusInterface["methods"]>>> = {},
    ) {
      const held = new Map(
        Object.entries(interfaces).map(([name, values]) => [name, new Map(Object.entries(values))]),
      );
      objects.set(path, held);
      stops.set(
        path,
        bus.serve(
          path,
          [...new Set([...held.keys(), ...Object.keys(methods)])].map(
            (name): DBusInterface => ({
              name,
              ...(methods[name] ? { methods: methods[name] } : {}),
              properties: Object.fromEntries(
                [...(held.get(name) ?? [])].map(([key, [signature]]) => [
                  key,
                  {
                    signature,
                    read: () => held.get(name)?.get(key)?.[1] ?? "",
                    write: (value: DBusValue) => {
                      held.get(name)?.set(key, [signature, value]);
                      changed(path, name, key);
                    },
                  },
                ]),
              ),
            }),
          ),
        ),
      );
      bus.emit(root, `${BUS}.ObjectManager`, "InterfacesAdded", {
        signature: "oa{sa{sv}}",
        body: [path, new Map([...held].map(([name, values]) => [name, variants(values)]))],
      });
    },
    get: (path: string, iface: string, key: string) => objects.get(path)?.get(iface)?.get(key)?.[1],
    /** Sets a property, or takes it away. */
    set(path: string, iface: string, key: string, typed: Typed | null) {
      const held = objects.get(path)?.get(iface);
      if (typed) held?.set(key, typed);
      else held?.delete(key);
      changed(path, iface, key);
    },
    remove(path: string) {
      const held = objects.get(path);
      if (!held) return;
      stops.get(path)?.();
      objects.delete(path);
      bus.emit(root, `${BUS}.ObjectManager`, "InterfacesRemoved", {
        signature: "oas",
        body: [path, [...held.keys()]],
      });
    },
  };
}
