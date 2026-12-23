import { expect, test } from "bun:test";
import { heldAddress, linkLocalOf } from "./own-side.ts";
import { hostLanAddress, IDENTITY_YORE } from "./yore6-addr.ts";

const ME = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
const lan = (key: string, host: string) =>
  hostLanAddress(IDENTITY_YORE, key).replace(/::1$/, `::${host}`);

test("the address an interface gives itself is made of its MAC", () => {
  expect(linkLocalOf("52:54:00:cb:00:01")).toBe("fe80::5054:ff:fecb:1");
  expect(linkLocalOf("00:22:15:38:b0:3d")).toBe("fe80::222:15ff:fe38:b03d");
});

test("the stack's own addresses, and not its guests'", () => {
  const held = heldAddress(() => ["10.0.2.1/24", `${lan(ME, "1")}/64`, "fe80::1/64"]);
  for (const address of [
    "10.0.2.1",
    "::ffff:10.0.2.1",
    "127.0.0.1",
    "127.8.8.8",
    "::1",
    "fe80::1%2",
    lan(ME, "1").toUpperCase(),
  ])
    expect([address, held(address)]).toEqual([address, true]);
  for (const address of ["10.0.2.15", "10.0.2.10", lan(ME, "50"), "fe80::2", "::2", "", "guest"])
    expect([address, held(address)]).toEqual([address, false]);
});
