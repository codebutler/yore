import { expect, test } from "bun:test";
import { LOGIN_CHIME, LOGOUT_CHIME } from "./system-sounds.ts";

test("login chime ascends in order", () => {
  for (let i = 1; i < LOGIN_CHIME.length; i++) {
    expect(LOGIN_CHIME[i]!.frequency).toBeGreaterThan(LOGIN_CHIME[i - 1]!.frequency);
    expect(LOGIN_CHIME[i]!.delay!).toBeGreaterThan(LOGIN_CHIME[i - 1]!.delay!);
  }
});

test("logout chime descends", () => {
  expect(LOGOUT_CHIME[1]!.frequency).toBeLessThan(LOGOUT_CHIME[0]!.frequency);
});
