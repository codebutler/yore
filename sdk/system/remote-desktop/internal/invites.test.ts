import { expect, test } from "bun:test";
import { RemoteDesktopInvites } from "./invites.ts";

test("invitations expire after ten minutes and serving teardown revokes them", () => {
  const invites = new RemoteDesktopInvites();
  const first = invites.issue(1000);
  expect(first).toMatch(/^[0-9a-f]{32}$/);
  expect(invites.valid(first, 1000 + 10 * 60_000 - 1)).toBe(true);
  expect(invites.valid(first, 1000 + 10 * 60_000)).toBe(false);
  const second = invites.issue(2000);
  invites.clear();
  expect(invites.valid(second, 2001)).toBe(false);
});
