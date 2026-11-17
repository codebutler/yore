import { fixturePromise } from "../../../std/testing/promise.ts";
import { test, expect } from "bun:test";
import {
  createPermissionGate,
  PermissionError,
  PERMISSIONS_PREF_KEY,
  programActionKey,
} from "./permissions.ts";

type PermissionAnswer = "always" | "once" | "never" | false;
interface GateFixtureOptions {
  saved?: Record<string, PermissionAnswer>;
  answer?: PermissionAnswer | ((appId: string) => PermissionAnswer);
}

function makeGate({ saved = {}, answer }: GateFixtureOptions = {}) {
  let store = { ...saved };
  const asks: string[] = [];
  const gate = createPermissionGate({
    load: () => fixturePromise(() => store),
    save: (map) => {
      return fixturePromise(() => {
        store = map;
      });
    },
    ask: (appId, label) => {
      return fixturePromise(() => {
        asks.push([appId, label]);
        return typeof answer === "function" ? answer(appId) : answer;
      });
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
  {
    expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
    await Promise.resolve();
  }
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
  {
    expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
    await Promise.resolve();
  }
  expect(getStore()).toEqual({ mail: "never" });
  // Next check denies from the store, no re-prompt.
  {
    expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
    await Promise.resolve();
  }
});

test("dismissal denies once without persisting", async () => {
  const { gate, asks, getStore } = makeGate({ answer: false });
  {
    expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
    await Promise.resolve();
  }
  expect(getStore()).toEqual({});
  // Asks again next time instead of remembering the dismissal.
  {
    expect(gate.check("mail", "quit", "Mail")).rejects.toBeInstanceOf(PermissionError);
    await Promise.resolve();
  }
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
    load: () => fixturePromise(() => ({})),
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
  const err = await gate.check("mail", "quit", "Mail").catch((e: unknown) => e);
  expect(err.code).toBe("PERMISSION_DENIED");
});

test("a gate's refusal can say what was refused (signing as the user)", async () => {
  const gate = createPermissionGate({
    load: () =>
      fixturePromise(() => ({
        [programActionKey("sign", { title: "Chat", path: "/Home/Scripts" })]: "never",
      })),
    save: async () => {},
    ask: () => "always",
    denied: (key) => `${key} may not sign`,
  });
  const err = await gate.check("sign:/Home/Scripts/Chat", "sign", "Chat").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(PermissionError);
  expect(err.message).toBe("sign:/Home/Scripts/Chat may not sign");
});

test("a program's signing key names its folder and title", () => {
  expect(programActionKey("sign", { title: "Chat", path: "/Home/Scripts" })).toBe(
    "sign:/Home/Scripts/Chat",
  );
  expect(programActionKey("sign", { title: "Chat", path: "" })).toBe("sign:Chat");
  expect(programActionKey("sign", { title: "", path: "/Home/Sites/web" })).toBe(
    "sign:/Home/Sites/web",
  );
});
