// What the network around the computer says of itself (mDNS), as Avahi hears it:
// the services of some types, and the address of a name.
import { DBusError, type DBusConnection } from "./dbus/connection.ts";
import { number, text } from "./dbus/objects.ts";

const AVAHI = "org.freedesktop.Avahi";
const BROWSER = `${AVAHI}.ServiceBrowser`;
/** Of the computer itself. */
const LOCAL = 8;
const ANY = -1;
const FAMILIES = [0, 1] as const;
/** Avahi itself waits for five seconds. */
const NAME_MS = 7000;

export interface HeardService {
  /** What it calls itself: no other of its type near it has the name. */
  readonly name: string;
  readonly type: string;
  /** The computer's name (`nas.local`). */
  readonly host: string;
  /** Its number, as it stands in an address: no name has to be looked up. */
  readonly address: string;
  readonly port: number;
  /** What it says of itself. */
  readonly says: ReadonlyMap<string, string>;
  /** This computer's own. */
  readonly isLocal: boolean;
}

/** Lines of `key=value`, as bytes; the keys in small letters. */
export function saysOf(lines: readonly Uint8Array[]): ReadonlyMap<string, string> {
  const says = new Map<string, string>();
  for (const line of lines) {
    const [, key, value] = /^([^=]+)=(.*)$/s.exec(new TextDecoder().decode(line)) ?? [];
    if (key) says.set(key.toLowerCase(), value ?? "");
  }
  return says;
}

const server = <T>(
  bus: DBusConnection,
  member: string,
  signature: string,
  body: readonly (string | number)[],
) =>
  bus.call({
    destination: AVAHI,
    path: "/",
    interface: `${AVAHI}.Server`,
    member,
    signature,
    body,
    timeout: NAME_MS,
  }) as Promise<T>;

/** The address of `nas.local`; null when nobody here has the name. */
export async function addressOfName(bus: DBusConnection, name: string): Promise<string | null> {
  try {
    const [, , , , address] = await server<readonly unknown[]>(bus, "ResolveHostName", "iisiu", [
      ANY,
      ANY,
      name,
      FAMILIES[0],
      0,
    ]);
    return typeof address === "string" ? address : null;
  } catch {
    // Or Avahi does not run.
    return null;
  }
}

/** Hears of services of `types` until the returned function runs. `changed` is
 *  told of all that are there, those of the first type first; `failed` once,
 *  when nobody can hear any. */
export function hearServices(
  bus: DBusConnection,
  types: readonly string[],
  changed: (services: readonly HeardService[]) => void,
  failed: (why: unknown) => void,
): () => void {
  const over = new AbortController();
  /** By name and type: the interfaces it is heard on, and what it says. */
  const heard = new Map<string, { readonly on: Set<string>; service: HeardService | null }>();
  const tell = () => {
    if (over.signal.aborted) return;
    const all = [...heard.values()].flatMap(({ service }) => (service ? [service] : []));
    changed(types.flatMap((type) => all.filter((each) => each.type === type)));
  };
  const resolve = async (
    name: string,
    type: string,
    domain: string,
  ): Promise<HeardService | null> => {
    let last: Error | null = null;
    for (const family of FAMILIES)
      try {
        const answer = await server<readonly unknown[]>(bus, "ResolveService", "iisssiu", [
          ANY,
          ANY,
          name,
          type,
          domain,
          family,
          0,
        ]);
        const address = String(answer[7]);
        // Of an address of one cable only, a program cannot say which cable.
        if (/^fe80:/i.test(address)) continue;
        return {
          name,
          type,
          host: String(answer[5]),
          address: address.includes(":") ? `[${address}]` : address,
          port: Number(answer[8]),
          says: saysOf(
            (answer[9] as readonly unknown[]).filter((each) => each instanceof Uint8Array),
          ),
          isLocal: (Number(answer[10]) & LOCAL) !== 0,
        };
      } catch (error) {
        last = error instanceof Error ? error : new Error(String(error));
      }
    if (last) throw last;
    return null;
  };
  const stop = bus.subscribe({ sender: AVAHI, interface: BROWSER }, ({ member, body = [] }) => {
    const [name, type, domain] = [text(body[2]), text(body[3]), text(body[4])];
    if (!types.includes(type)) return;
    const key = `${type} ${name}.${domain}`;
    const on = `${String(number(body[0]))} ${String(number(body[1]))}`;
    if (member === "ItemRemove") {
      const entry = heard.get(key);
      entry?.on.delete(on);
      if (entry && !entry.on.size && heard.delete(key)) tell();
      return;
    }
    if (member !== "ItemNew") return;
    const entry = heard.get(key) ?? { on: new Set<string>(), service: null };
    const isNew = !heard.has(key);
    entry.on.add(on);
    heard.set(key, entry);
    if (!isNew) return;
    resolve(name, type, domain).then(
      (found) => {
        if (!found || heard.get(key) !== entry) return;
        entry.service = found;
        tell();
      },
      (error: unknown) => {
        console.warn(`[avahi] ${name} does not say where it is:`, String(error));
      },
    );
  });
  const browsers: string[] = [];
  const free = (path: string) => {
    bus
      .call({ destination: AVAHI, path, interface: BROWSER, member: "Free" })
      // It goes with the connection, too.
      .catch(() => {});
  };
  void (async () => {
    for (const type of types) {
      const [path] = await server<readonly [string]>(bus, "ServiceBrowserNew", "iissu", [
        ANY,
        ANY,
        type,
        "",
        0,
      ]);
      if (over.signal.aborted) free(path);
      else browsers.push(path);
    }
  })().catch((error: unknown) => {
    if (!over.signal.aborted)
      failed(
        error instanceof DBusError ? new Error("Avahi does not run.", { cause: error }) : error,
      );
  });
  return () => {
    over.abort();
    stop();
    for (const path of browsers) free(path);
  };
}
