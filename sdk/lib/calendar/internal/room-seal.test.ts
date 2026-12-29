import { expect, test } from "bun:test";
import { openPassword, sealPassword } from "./room-seal.ts";

const ME = new Uint8Array(32).fill(7);
const PASSWORD = "ab".repeat(16);

test("a room's password opens for the identity and the event it was sealed for", async () => {
  const sealed = await sealPassword(ME, "party", "cal-party", PASSWORD);
  expect(sealed).not.toContain(PASSWORD);
  expect(await openPassword(ME, "party", "cal-party", sealed)).toBe(PASSWORD);
  const another = new Uint8Array(32).fill(8);
  expect(await openPassword(another, "party", "cal-party", sealed)).toBeNull();
  expect(await openPassword(ME, "lunch", "cal-party", sealed)).toBeNull();
  expect(await openPassword(ME, "party", "cal-lunch", sealed)).toBeNull();
  for (const text of ["", "00", "not hexadecimal", sealed.slice(2), `${sealed}00`])
    expect(await openPassword(ME, "party", "cal-party", text)).toBeNull();
});

test("two desktops seal a password alike, and another one otherwise", async () => {
  const seal = (event: string, password: string) => sealPassword(ME, event, "cal-party", password);
  const sealed = await seal("party", PASSWORD);
  expect(await seal("party", PASSWORD)).toBe(sealed);
  const nonce = (text: string) => text.slice(0, 24);
  expect(nonce(await seal("party", "cd".repeat(16)))).not.toBe(nonce(sealed));
  expect(nonce(await seal("lunch", PASSWORD))).not.toBe(nonce(sealed));
});
