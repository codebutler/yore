import { expect, test } from "bun:test";
import { parseInputDevices } from "./input-devices.ts";

const FULL = "B: KEY=402000000 3803078f800d001 feffffdfffefffff fffffffffffffffe";
const part = (
  bus: string,
  name: string,
  phys: string,
  handlers: string,
  ...more: readonly string[]
) =>
  [
    `I: Bus=${bus} Vendor=0001 Product=0001 Version=ab41`,
    `N: Name="${name}"`,
    `P: Phys=${phys}`,
    `H: Handlers=${handlers}`,
    ...more,
  ].join("\n");

test("each keyboard and pointer is one device, whatever parts the kernel makes of it", () => {
  const listing = [
    part("0019", "Power Button", "LNXPWRBN/button/input0", "kbd event0", "B: KEY=10000000000000 0"),
    part(
      "0011",
      "AT Translated Set 2 keyboard",
      "isa0060/serio0/input0",
      "sysrq kbd event3 leds",
      FULL,
    ),
    part(
      "0018",
      "ELAN Touchpad",
      "i2c-ELAN0001:00",
      "mouse0 event5",
      "B: PROP=5",
      "B: KEY=e520 10000 0 0 0 0",
    ),
    part("0018", "ELAN Touchscreen", "i2c-ELAN0002:00", "mouse1 event6", "B: PROP=2"),
    part("0003", "Gamer Mouse", "usb-1/input0", "mouse2 event7", "B: PROP=0"),
    part("0003", "Gamer Mouse Keyboard", "usb-1/input1", "sysrq kbd event8", FULL),
    part("0003", "Low Keyboard Consumer Control", "usb-2/input1", "kbd event10", "B: KEY=3f 0"),
    part("0003", "Low Keyboard", "usb-2/input0", "sysrq kbd event9 leds", FULL),
    part("0005", "Travel Keyboard", "aa:bb", "sysrq kbd event11 leds", FULL),
    part("0005", "Magic Trackpad", "aa:bb", "mouse3 event13", "U: Uniq=cc:dd", "B: PROP=5"),
    part("0003", "A program's own", "", "sysrq kbd event12", FULL),
  ].join("\n\n");
  expect(parseInputDevices(listing)).toEqual([
    {
      id: "isa0060/serio0",
      name: "AT Translated Set 2 keyboard",
      kind: "keyboard",
      builtIn: true,
      bluetooth: false,
    },
    {
      id: "i2c-ELAN0001:00",
      name: "ELAN Touchpad",
      kind: "touchpad",
      builtIn: true,
      bluetooth: false,
    },
    { id: "usb-1", name: "Gamer Mouse", kind: "mouse", builtIn: false, bluetooth: false },
    { id: "usb-2", name: "Low Keyboard", kind: "keyboard", builtIn: false, bluetooth: false },
    { id: "cc:dd", name: "Magic Trackpad", kind: "touchpad", builtIn: false, bluetooth: true },
    { id: "aa:bb", name: "Travel Keyboard", kind: "keyboard", builtIn: false, bluetooth: true },
  ]);
  expect(parseInputDevices("")).toEqual([]);
});
