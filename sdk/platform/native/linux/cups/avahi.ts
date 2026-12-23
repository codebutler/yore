// The printers that say they are there: on the network, and those on a cable
// that ipp-usb speaks for. Avahi hears them.
import { DBusError, type DBusConnection } from "../dbus/connection.ts";
import { number, text } from "../dbus/objects.ts";

const AVAHI = "org.freedesktop.Avahi";
const BROWSER = `${AVAHI}.ServiceBrowser`;
/** The one that is encrypted counts, where a printer has both. */
const TYPES = ["_ipps._tcp", "_ipp._tcp"] as const;
/** Of the computer itself. */
const LOCAL = 8;
const ANY = -1;
const FAMILIES = [0, 1] as const;

export interface HeardPrinter {
  /** What it calls itself: no other near it has the name. */
  readonly name: string;
  /** What it is asked at, by its number: no name has to be looked up. */
  readonly uri: string;
  /** The number that no other printer has; "" where it says none. Anybody can
   *  say another's: it tells two printers apart that share a name by chance. */
  readonly uuid: string;
  /** What it says of itself (`ty`, `note`, `pdl`, …). */
  readonly says: ReadonlyMap<string, string>;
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

/** Hears of printers until the returned function runs. `changed` is told of
 *  all that are there; `failed` once, when nobody can hear any. */
export function hearPrinters(
  bus: DBusConnection,
  changed: (printers: readonly HeardPrinter[]) => void,
  failed: (why: unknown) => void,
): () => void {
  const server = <T>(member: string, signature: string, body: readonly (string | number)[]) =>
    bus.call({
      destination: AVAHI,
      path: "/",
      interface: `${AVAHI}.Server`,
      member,
      signature,
      body,
    }) as Promise<T>;
  const over = new AbortController();
  /** By name and type: the interfaces it is heard on, and what it says. */
  const heard = new Map<string, { readonly on: Set<string>; printer: HeardPrinter | null }>();
  let told = "";
  const tell = () => {
    if (over.signal.aborted) return;
    const all = new Map<string, HeardPrinter>();
    for (const type of TYPES)
      for (const [key, { printer }] of heard)
        if (printer && key.startsWith(`${type} `) && !all.has(printer.name))
          all.set(printer.name, printer);
    // One that is found again another way is no news.
    const now = [...all.values()].map(({ name, uri, uuid }) => `${name} ${uri} ${uuid}`).join("\n");
    if (now !== told) changed([...all.values()]);
    told = now;
  };
  const resolve = async (name: string, type: string, domain: string) => {
    let last: Error | null = null;
    for (const family of FAMILIES)
      try {
        const answer = await server<readonly unknown[]>("ResolveService", "iisssiu", [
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
        const says = saysOf(
          (answer[9] as readonly unknown[]).filter((each) => each instanceof Uint8Array),
        );
        const host = address.includes(":") ? `[${address}]` : address;
        const path = (says.get("rp") ?? "").replace(/^\/+/, "");
        return {
          printer: {
            name,
            uri: `${type === "_ipps._tcp" ? "ipps" : "ipp"}://${host}:${String(answer[8])}/${path}`,
            uuid: (says.get("uuid") ?? "").toLowerCase(),
            says,
          },
          // CUPS's own queues, which it offers to others, are here already.
          isOurs: (Number(answer[10]) & LOCAL) !== 0 && /^(printers|classes)\//.test(path),
        };
      } catch (error) {
        last = error instanceof Error ? error : new Error(String(error));
      }
    if (last) throw last;
    return null;
  };
  const stop = bus.subscribe({ sender: AVAHI, interface: BROWSER }, ({ member, body = [] }) => {
    const [name, type, domain] = [text(body[2]), text(body[3]), text(body[4])];
    if (!TYPES.some((each) => each === type)) return;
    const key = `${type} ${name}.${domain}`;
    const on = `${String(number(body[0]))} ${String(number(body[1]))}`;
    if (member === "ItemRemove") {
      const entry = heard.get(key);
      entry?.on.delete(on);
      if (entry && !entry.on.size && heard.delete(key)) tell();
      return;
    }
    if (member !== "ItemNew") return;
    const entry = heard.get(key) ?? { on: new Set<string>(), printer: null };
    const isNew = !heard.has(key);
    entry.on.add(on);
    heard.set(key, entry);
    if (!isNew) return;
    resolve(name, type, domain).then(
      (found) => {
        if (!found || found.isOurs || heard.get(key) !== entry) return;
        entry.printer = found.printer;
        tell();
      },
      (error: unknown) => {
        console.warn(`[printing] ${name} does not say where it is:`, String(error));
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
    for (const type of TYPES) {
      const [path] = await server<readonly [string]>("ServiceBrowserNew", "iissu", [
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
        error instanceof DBusError
          ? new Error("Nothing here looks for printers: Avahi does not run.", { cause: error })
          : error,
      );
  });
  return () => {
    over.abort();
    stop();
    for (const path of browsers) free(path);
  };
}
