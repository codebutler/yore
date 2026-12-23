// The keyboards and pointers the kernel has (`/proc/bus/input/devices`).
import { readFileSync, watch, type FSWatcher } from "node:fs";
import type { InputDevice, InputDevicesHost } from "../../input-devices.ts";
import { listLayouts } from "./keyboard-layouts.ts";

const BLUETOOTH = "0005";
/** The PS/2 ports, I2C, SPI and RMI (many touchpads): what is soldered to the board. */
const BUILT_IN = new Set(["0011", "0018", "001c", "001d"]);
/** The kernel's bits of the letters' first row (KEY_Q to KEY_P). A remote's or
 *  a power button's keys are no keyboard. */
const LETTERS = 0x3ffn << 16n;
/** INPUT_PROP_POINTER with INPUT_PROP_BUTTONPAD or not, and never DIRECT, which
 *  is a touch screen's. */
const POINTER = 1n;
const DIRECT = 2n;

/** A bitmap as the kernel writes it: words in hexadecimal, the last the
 *  lowest. */
const lowBits = (words: string) => {
  const last = words.split(/\s+/).at(-1);
  return last && /^[\da-f]+$/i.test(last) ? BigInt(`0x${last}`) : 0n;
};

/** What one part of a device is, by its entry; null for what is neither
 *  keyboard nor pointer. */
function kindOf(field: (key: string) => string): InputDevice["kind"] | null {
  const properties = lowBits(field("B: PROP="));
  if (/\bmouse\d+/.test(field("H: Handlers=")) && !(properties & DIRECT))
    return properties & POINTER ? "touchpad" : "mouse";
  return (lowBits(field("B: KEY=")) & LETTERS) === LETTERS ? "keyboard" : null;
}

/** One entry for each device: the kernel has one for every part of it (a
 *  mouse's extra buttons are a keyboard to it). */
export function parseInputDevices(listing: string): readonly InputDevice[] {
  const devices = new Map<string, InputDevice[]>();
  for (const block of listing.split(/\n\s*\n/)) {
    const field = (key: string) => new RegExp(`^${key}(.*)$`, "m").exec(block)?.[1]?.trim() ?? "";
    const bus = /^I: Bus=([\da-f]{4})/im.exec(block)?.[1]?.toLowerCase() ?? "";
    const bluetooth = bus === BLUETOOTH;
    // On Bluetooth all have the place of the one radio, and an address each.
    const place = (bluetooth && field("U: Uniq=")) || field("P: Phys=");
    const id = place.replace(/\/input\d+$/, "");
    const name = field('N: Name="').replace(/"$/, "").trim();
    const kind = kindOf(field);
    // What a program makes up is plugged in nowhere.
    if (!id || !name || !kind) continue;
    devices.set(id, [
      ...(devices.get(id) ?? []),
      { id, name, kind, builtIn: BUILT_IN.has(bus), bluetooth },
    ]);
  }
  return [...devices.values()]
    .flatMap((parts) => {
      // The shortest name is the device's own, and one that points is a mouse.
      const [named] = parts.sort((a, b) => a.name.length - b.name.length);
      const kind = parts.find((each) => each.kind !== "keyboard")?.kind ?? "keyboard";
      return named ? [{ ...named, kind }] : [];
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The nodes of one device come one after another. */
const SETTLE_MS = 200;

/** Reads them when asked, and follows them while something listens. */
export function openInputDevices(
  options: { readonly listing?: string; readonly nodes?: string } = {},
): InputDevicesHost & { dispose(): void } {
  const { listing = "/proc/bus/input/devices", nodes = "/dev/input" } = options;
  const listeners = new Set<() => void>();
  let watcher: FSWatcher | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    watcher?.close();
    watcher = null;
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return {
    read() {
      try {
        return parseInputDevices(readFileSync(listing, "utf8"));
      } catch {
        return [];
      }
    },
    layouts: () => listLayouts(),
    subscribe(listener) {
      listeners.add(listener);
      const leave = () => {
        listeners.delete(listener);
        if (!listeners.size) stop();
      };
      try {
        if (watcher) return leave;
        watcher = watch(nodes, () => {
          timer ??= setTimeout(() => {
            timer = null;
            for (const each of listeners) each();
          }, SETTLE_MS);
        });
        // Without a listener it would end the program.
        watcher.on("error", (error) => {
          console.warn("[input] new devices are not seen:", String(error));
          stop();
        });
      } catch {
        // A computer without any.
      }
      return leave;
    },
    dispose() {
      listeners.clear();
      stop();
    },
  };
}
