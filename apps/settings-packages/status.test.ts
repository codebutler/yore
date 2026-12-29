import { expect, test } from "bun:test";
import { packageRowStatus } from "./status.ts";

const pkg = (over: Partial<Parameters<typeof packageRowStatus>[0]>) => ({
  kind: "disc",
  state: "missing",
  published: true,
  bytes: 2_319_384_576,
  ownerTitle: "Atlas",
  installedVersion: null,
  ...over,
});

test("an unpublished channel row reads Not published yet and offers nothing", () => {
  expect(packageRowStatus(pkg({ published: false, bytes: 0 }))).toEqual({
    line: "Atlas · Not published yet",
    actions: [],
  });
});

test("a host that cannot be reached reads so and offers no Install", () => {
  // Unknown whether it is published: never claimed unpublished.
  expect(packageRowStatus(pkg({ published: null, bytes: 0 }))).toEqual({
    line: "Atlas · Can't reach the package host",
    actions: [],
  });
  // A seed with a size keeps it.
  expect(packageRowStatus(pkg({ published: null }))).toEqual({
    line: "Atlas · 2.3 GB · Can't reach the package host",
    actions: [],
  });
});

test("the other states keep their words and buttons", () => {
  expect(packageRowStatus(pkg({}))).toEqual({
    line: "Atlas · 2.3 GB · Not installed",
    actions: ["Install"],
  });
  // Size unknown (offline, nothing published known): no empty " ·  · ".
  expect(packageRowStatus(pkg({ bytes: 0 })).line).toBe("Atlas · Not installed");
  // No app owns it: nothing in the place of the name.
  expect(packageRowStatus(pkg({ ownerTitle: "—" })).line).toBe("2.3 GB · Not installed");
  expect(packageRowStatus(pkg({ state: "current", installedVersion: "3" }))).toEqual({
    line: "Atlas · 2.3 GB · Installed · v3",
    actions: ["Remove"],
  });
  expect(packageRowStatus(pkg({ state: "stale" })).actions).toEqual(["Update", "Remove"]);
  expect(packageRowStatus(pkg({ state: "unavailable" }))).toEqual({
    line: "Atlas · 2.3 GB · Not available on this computer",
    actions: [],
  });
  // Installed while unpublished (state current): a normal installed row.
  expect(packageRowStatus(pkg({ state: "current", published: true, bytes: 0 })).actions).toEqual([
    "Remove",
  ]);
});
