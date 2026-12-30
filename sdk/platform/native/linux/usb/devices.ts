// The USB devices that show their files: phones and cameras. Read from the
// kernel's own list (sysfs), which asks no device anything.
import { readdirSync, readFileSync } from "node:fs";
import { connect, type NetConnectOpts, type Socket } from "node:net";
import { join } from "node:path";
// @ts-expect-error -- bun:ffi is provided only by the pinned native runtime.
import * as runtimeFFI from "bun:ffi";
import { plainName } from "../../../../std/plain-name.ts";

export interface FileDevice {
  /** The same for as long as it is plugged in, and the next time where it has a
   *  number of its own. */
  readonly id: string;
  /** What it is called. */
  readonly name: string;
  /** Its file (`/dev/bus/usb/001/005`). */
  readonly node: string;
  readonly interface: number;
  readonly in: number;
  readonly out: number;
}

/** "Still image", the one way (PIMA 15740) that cameras and phones speak. */
const PICTURES = "060101";
/** Older phones call it nothing, and give it the name. */
const MTP = /\bMTP\b/i;

const said = (folder: string, name: string): string => {
  try {
    return readFileSync(join(folder, name), "utf8").trim();
  } catch {
    // It says nothing of this, or is gone by now.
    return "";
  }
};
const entries = (folder: string): string[] => {
  try {
    return readdirSync(folder).sort();
  } catch {
    return [];
  }
};

/** What the device says it is called, or "" (plainName has words for that). */
const named = (name: string) => (name ? plainName(name) : "");

function deviceAt(folder: string, name: string): FileDevice | null {
  for (const each of entries(folder)) {
    if (!each.startsWith(`${name}:`)) continue;
    const at = join(folder, each);
    const kind = ["bInterfaceClass", "bInterfaceSubClass", "bInterfaceProtocol"]
      .map((part) => said(at, part))
      .join("");
    if (kind !== PICTURES && !(kind.startsWith("ff") && MTP.test(said(at, "interface")))) continue;
    const bulk = entries(at)
      .filter((end) => end.startsWith("ep_") && said(join(at, end), "type") === "Bulk")
      .map((end) => Number.parseInt(said(join(at, end), "bEndpointAddress"), 16));
    const [input, output] = [bulk.find((end) => end & 0x80), bulk.find((end) => !(end & 0x80))];
    const [bus, number] = [said(folder, "busnum"), said(folder, "devnum")];
    if (input === undefined || output === undefined || !bus || !number) continue;
    const maker = named(said(folder, "manufacturer"));
    const product = named(said(folder, "product"));
    const serial = said(folder, "serial");
    return {
      id: `${said(folder, "idVendor")}:${said(folder, "idProduct")}:${serial || name}`,
      name:
        (product.toLowerCase().startsWith(maker.toLowerCase())
          ? product
          : `${maker} ${product}`.trim()) || "Camera",
      node: `/dev/bus/usb/${bus.padStart(3, "0")}/${number.padStart(3, "0")}`,
      interface: Number.parseInt(said(at, "bInterfaceNumber"), 16),
      in: input,
      out: output,
    };
  }
  return null;
}

export function fileDevices(list = "/sys/bus/usb/devices"): FileDevice[] {
  return entries(list).flatMap((name) => {
    // (Those with a ":" are their interfaces.)
    const found = name.includes(":") ? null : deviceAt(join(list, name), name);
    return found ? [found] : [];
  });
}

interface Pipes {
  yore_usb_open(node: Uint8Array, interface_: number, input: number, output: number): number;
}
let opened: Pipes | null = null;
const pipes = (library: string): Pipes =>
  (opened ??= (
    runtimeFFI.dlopen as unknown as (path: string, symbols: object) => { symbols: Pipes }
  )(library, {
    yore_usb_open: { args: ["ptr", "u32", "u32", "u32"], returns: "i32" },
  }).symbols);

const [EACCES, EBUSY] = [13, 16];

/** The device's pipes as one socket (bulk.c). */
export function openPipes(device: FileDevice, library: string): Socket {
  const made = pipes(library).yore_usb_open(
    new TextEncoder().encode(`${device.node}\0`),
    device.interface,
    device.in,
    device.out,
  );
  if (made >= 0) return connect({ fd: made } as unknown as NetConnectOpts);
  throw new Error(
    made === -EBUSY
      ? "Another program is using it"
      : made === -EACCES
        ? "You are not allowed to use it"
        : "It was unplugged",
  );
}
