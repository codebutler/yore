import { expect, test } from "bun:test";
import type { PackageInfo } from "../../sdk/system/packages.ts";
import { packageRowStatus, whileAsking } from "./status.ts";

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

test("while the hosts are asked, a package that is not here is being looked up", () => {
  expect(packageRowStatus({ ...pkg({ published: null, bytes: 0 }), checking: true })).toEqual({
    line: "Atlas · Checking…",
    actions: [],
  });
  // What is installed is known without them.
  expect(
    packageRowStatus({ ...pkg({ state: "current", installedVersion: "3" }), checking: true })
      .actions,
  ).toEqual(["Remove"]);
});

test("a list shown again keeps what the hosts said of a package that has not changed", () => {
  const info = (over: Partial<PackageInfo>): PackageInfo => ({
    id: "omnia",
    title: "Omnia Reference",
    icon: "px-cd",
    kind: "disc",
    bytes: 5,
    version: "2",
    state: "current",
    unavailableReason: null,
    published: true,
    installedVersion: "2",
    owner: "omnia",
    ownerTitle: "Omnia",
    running: false,
    ...over,
  });
  const before = [
    info({ state: "stale", version: "3" }),
    info({ id: "atlas", state: "missing", installedVersion: null, bytes: 9 }),
    info({ id: "gone", state: "current" }),
  ];
  const known = [
    info({ running: true }),
    info({ id: "atlas", state: "missing", installedVersion: null, bytes: 0, published: null }),
    info({ id: "gone", state: "missing", installedVersion: null, published: null }),
  ];
  const shown = whileAsking(known, before);
  expect(shown[0]).toMatchObject({ state: "stale", version: "3", running: true });
  expect(shown[1]).toMatchObject({ bytes: 9, published: true });
  expect(shown[1]?.checking).toBeUndefined();
  // Removed meanwhile.
  expect(shown[2]).toMatchObject({ state: "missing", checking: true });
  // The first time there is nothing to keep.
  expect(whileAsking(known, []).every((each) => each.checking === true)).toBe(true);
});
