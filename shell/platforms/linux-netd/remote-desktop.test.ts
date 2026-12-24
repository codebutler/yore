import { expect, test } from "bun:test";
import type { VisitAnswer } from "../../../sdk/platform/native/linux/visit-wire.ts";
import type { PeerRequest } from "../../../sdk/system/yorenet/internal/peer-request.ts";
import { createAdmission } from "./remote-desktop.ts";

const KEY = "a".repeat(64);

function admission(answers: (VisitAnswer | null)[]) {
  const trusted = new Set<string>();
  const blocked = new Set<string>();
  const asked: string[] = [];
  const made = createAdmission(
    {
      decide: (key, grant) =>
        blocked.has(key) ? "blocked" : trusted.has(`${grant} ${key}`) ? "trusted" : "ask",
      trust: (key, _name, grant) => Boolean(trusted.add(`${grant} ${key}`)),
      block: (key) => Boolean(blocked.add(key)),
    },
    ({ grant }) => {
      asked.push(grant);
      return Promise.resolve(answers.shift() ?? null);
    },
    ["view", "control"],
  );
  const wants = (grant: string, more: Partial<PeerRequest> = {}) =>
    made.ask({ pubkey: KEY, name: "Ada", grant, title: "", wants: "", ...more });
  return { ...made, wants, asked };
}

test("whoever is trusted comes in without a question, until the user sends them away", async () => {
  const { wants, sentAway, asked } = admission(["always", "once", "always"]);
  expect(await wants("view")).toBe("allow");
  expect(await wants("view")).toBe("allow");
  expect(asked).toEqual(["view"]);
  sentAway(KEY, ["view", "control"]);
  // Once is this once: the next time is a question again.
  expect(await wants("view")).toBe("allow");
  expect(await wants("view")).toBe("allow");
  expect(asked).toEqual(["view", "view", "view"]);
  expect(await wants("view")).toBe("allow");
  expect(asked).toHaveLength(3);
});

test("control taken back is asked for again, the picture is not", async () => {
  const { wants, sentAway, asked } = admission(["always", "deny"]);
  expect(await wants("control", { trustGrants: ["view", "control"] })).toBe("allow");
  sentAway(KEY, ["control"]);
  expect(await wants("view")).toBe("allow");
  expect(await wants("control")).toBe("deny");
  expect(asked).toEqual(["control", "control"]);
});

test("nobody asked is a no, and a blocked one is not asked about", async () => {
  const { wants, asked } = admission([null, "block"]);
  expect(await wants("view")).toBe("deny");
  expect(await wants("view")).toBe("block");
  expect(await wants("view")).toBe("block");
  expect(asked).toHaveLength(2);
});
