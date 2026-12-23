import { expect, test } from "bun:test";
import type { RecentClient } from "../../sdk/system/sharing/internal/activity.ts";
import { neighbor } from "./sharing-icon.ts";

const visit: RecentClient = { service: "web", peer: "Bob", name: "", key: "", at: 0 };

test("a computer that proved no key is said to be unverified, whatever it calls itself", () => {
  expect(neighbor(visit)).toBe("Unverified (Bob)");
  expect(neighbor({ ...visit, name: "Bob" })).toBe("Unverified (Bob)");
  expect(neighbor({ ...visit, peer: "\u202eboB" })).toBe("Unverified (boB)");
  expect(neighbor({ ...visit, name: "Bob", key: "ab".repeat(32) })).toBe("Bob (abababababab…)");
});
