// The printers that say they are there: on the network, and those on a cable
// that ipp-usb speaks for.
import { hearServices, type HeardService } from "../avahi.ts";
import type { DBusConnection } from "../dbus/connection.ts";

/** The one that is encrypted counts, where a printer has both. */
const IPPS = "_ipps._tcp";
const TYPES = [IPPS, "_ipp._tcp"];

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

function printerOf({ name, type, address, port, says, isLocal }: HeardService): HeardPrinter[] {
  const path = (says.get("rp") ?? "").replace(/^\/+/, "");
  // CUPS's own queues, which it offers to others, are here already.
  if (isLocal && /^(printers|classes)\//.test(path)) return [];
  const uri = `${type === IPPS ? "ipps" : "ipp"}://${address}:${String(port)}/${path}`;
  return [{ name, uri, uuid: (says.get("uuid") ?? "").toLowerCase(), says }];
}

/** Hears of printers until the returned function runs. `changed` is told of
 *  all that are there; `failed` once, when nobody can hear any. */
export function hearPrinters(
  bus: DBusConnection,
  changed: (printers: readonly HeardPrinter[]) => void,
  failed: (why: unknown) => void,
): () => void {
  let told = "";
  return hearServices(
    bus,
    TYPES,
    (services) => {
      const all = new Map<string, HeardPrinter>();
      for (const printer of services.flatMap(printerOf))
        if (!all.has(printer.name)) all.set(printer.name, printer);
      // One that is found again another way is no news.
      const now = Array.from(all.values(), ({ name, uri, uuid }) => `${name} ${uri} ${uuid}`).join(
        "\n",
      );
      if (now !== told) changed([...all.values()]);
      told = now;
    },
    (why) => {
      failed(
        why instanceof Error
          ? new Error(`Nothing here looks for printers: ${why.message}`, { cause: why })
          : why,
      );
    },
  );
}
