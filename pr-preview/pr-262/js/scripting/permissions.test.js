// @ts-nocheck
import { test, expect } from "bun:test";
import { createPermissionGate, PermissionError, PERMISSIONS_PREF_KEY } from "./permissions.js";

function makeGate({ saved = {}, answer } = {}) {
  let store = { ...saved };
  const asks = [];
  const gate = createPermissionGate({
    load: async () => store,
    save: async (map) => {
      store = map;
    },
    ask: async (appId, label) => {
      asks.push([appId, label]);
      return typeof answer === "function" ? answer(appId) : answer;
    },
  });
  return { gate, asks, getStore: () => store };
}

test("pref key is stable", () => {
  expect(PERMISSIONS_PREF_KEY).toBe("scriptAppPermissions");
});

test("persisted 'always' allows without prompting", async () => {
  const { gate, asks } = makeGate({ saved: { mail: "always" } });
  await gate.check("mail", "openCompose", "Mail");
  expect(asks).toEqual([]);
});

test("persisted 'never' denies without prompting", async () => {
  const { gate, asks } = makeGate({ saved: { mail: "never" } });
  await expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
  expect(asks).toEqual([]);
});

test("'always' answer persists and skips future prompts", async () => {
  const { gate, asks, getStore } = makeGate({ answer: "always" });
  await gate.check("mail", "openCompose", "Mail");
  await gate.check("mail", "quit", "Mail");
  expect(asks).toEqual([["mail", "Mail"]]);
  expect(getStore()).toEqual({ mail: "always" });
});

test("'once' answer allows for the gate lifetime but persists nothing", async () => {
  const { gate, asks, getStore } = makeGate({ answer: "once" });
  await gate.check("mail", "openCompose", "Mail");
  await gate.check("mail", "quit", "Mail");
  expect(asks).toEqual([["mail", "Mail"]]);
  expect(getStore()).toEqual({});
});

test("'never' answer denies and persists", async () => {
  const { gate, getStore } = makeGate({ answer: "never" });
  await expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
  expect(getStore()).toEqual({ mail: "never" });
  // Next check denies from the store, no re-prompt.
  await expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
});

test("dismissal denies once without persisting", async () => {
  const { gate, asks, getStore } = makeGate({ answer: false });
  await expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
  expect(getStore()).toEqual({});
  // Asks again next time instead of remembering the dismissal.
  await expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
  expect(asks).toHaveLength(2);
});

test("permission is per-app: granting mail doesn't cover text", async () => {
  const { gate, asks } = makeGate({ answer: "once" });
  await gate.check("mail", "openCompose", "Mail");
  await gate.check("text", "show", "Text");
  expect(asks).toEqual([
    ["mail", "Mail"],
    ["text", "Text"],
  ]);
});

test("concurrent checks for the same app share one prompt", async () => {
  let resolveAsk;
  const asks = [];
  const gate = createPermissionGate({
    load: async () => ({}),
    save: async () => {},
    ask: (appId) => {
      asks.push(appId);
      return new Promise((r) => {
        resolveAsk = r;
      });
    },
  });
  const a = gate.check("mail", "openCompose", "Mail");
  const b = gate.check("mail", "quit", "Mail");
  await Promise.resolve();
  resolveAsk("once");
  await Promise.all([a, b]);
  expect(asks).toEqual(["mail"]);
});

test("denial carries the PERMISSION_DENIED code", async () => {
  const { gate } = makeGate({ answer: "never" });
  const err = await gate.check("mail", "quit", "Mail").catch((e) => e);
  expect(err.code).toBe("PERMISSION_DENIED");
});
