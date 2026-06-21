// @ts-nocheck
import { test, expect } from "bun:test";
import { dedupeName, makeVmRecord } from "./store.js";

test("dedupeName returns base when free", () => {
  expect(dedupeName("FreeDOS", [])).toBe("FreeDOS");
});

test("dedupeName appends the first free counter", () => {
  expect(dedupeName("FreeDOS", ["FreeDOS"])).toBe("FreeDOS 2");
  expect(dedupeName("FreeDOS", ["FreeDOS", "FreeDOS 2"])).toBe("FreeDOS 3");
});

test("makeVmRecord builds a full record", () => {
  const rec = makeVmRecord(
    { name: "FreeDOS", backendId: "v86", profileId: "freedos" },
    1000,
    () => "fixed-id",
  );
  expect(rec).toEqual({
    id: "fixed-id",
    name: "FreeDOS",
    backendId: "v86",
    profileId: "freedos",
    createdAt: 1000,
    lastBootedAt: null,
  });
});
