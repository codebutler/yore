import { fixturePromise } from "../../../sdk/std/testing/promise.ts";
// Proves the eval PIPELINE headless (mock engine → tool loop → simulated tools
// → grader). The real model inference needs a GPU; this pins that a correct
// model response scores pass and a wrong one scores fail, so when the browser
// runner reports numbers, the scoring behind them is trusted.

import { describe, expect, test } from "bun:test";
import { required } from "../../../sdk/std/testing/required.ts";
import { SCENARIOS, simulatedTools, type RunResult } from "./suite.ts";
import { runScenario, scorecard } from "./run-scenario.ts";

const SPECS = [
  { name: "open_app", description: "", parameters: { type: "object", properties: {} } },
  { name: "tell_app", description: "", parameters: { type: "object", properties: {} } },
  { name: "get_time", description: "", parameters: { type: "object", properties: {} } },
  { name: "list_apps", description: "", parameters: { type: "object", properties: {} } },
];

// A mock engine that replies with a fixed queue of assistant messages. For a
// tools scenario each turn consumes: decisions… then a reply. For chat it's
// one message per turn.
function scripted(messages: { content: string }[]) {
  let i = 0;
  return {
    chat: {
      completions: {
        create: () =>
          fixturePromise(() => ({ choices: [{ message: messages[i++] ?? { content: "" } }] })),
      },
    },
  };
}
const dec = (o: { name: string; arguments: Record<string, unknown> }[]) => ({
  content: JSON.stringify(o),
});
const byId = (id: string) =>
  required(
    SCENARIOS.find((s) => s.id === id),
    `eval scenario ${id}`,
  );
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error("Expected a JSON object");
  return value;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Expected a JSON array");
  return value;
}

describe("eval suite grading", () => {
  test("simulated app catalog excludes retired Calc and exposes live Mail verbs", async () => {
    const execute = simulatedTools(
      ["mail", "text"],
      [{ appId: "mail", verbs: { compose: { args: { to: "string" } } } }],
    );
    expect((await execute({ name: "open_app", arguments: { app: "calc" } })).result).toContain(
      "no such app",
    );
    const dictionary: unknown = JSON.parse(
      (await execute({ name: "list_app_dictionary", arguments: {} })).result,
    );
    expect(record(record(array(record(dictionary).apps)[0]).verbs).compose).toBeDefined();
    expect(
      (await execute({ name: "tell_app", arguments: { app: "mail", verb: "invented" } })).result,
    ).toContain("no such verb");
    await execute({ name: "open_app", arguments: { app: "mail" } });
    const open: unknown = JSON.parse((await execute({ name: "list_open", arguments: {} })).result);
    expect(record(array(open)[0]).app).toBe("mail");
  });

  test("chat-fact: 'Paris' passes, wrong answer fails", async () => {
    const good = await runScenario(byId("chat-fact"), {
      engine: scripted([{ content: "The capital of France is Paris." }]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(good.grade.pass).toBe(true);

    const bad = await runScenario(byId("chat-fact"), {
      engine: scripted([{ content: "I'm not sure, sorry." }]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(bad.grade.pass).toBe(false);
  });

  test("tool-compose: composing the requested draft passes; plain reply fails", async () => {
    const good = await runScenario(byId("tool-compose"), {
      engine: scripted([
        dec([
          {
            name: "tell_app",
            arguments: {
              app: "mail",
              verb: "compose",
              args: { to: "alice@example.com", subject: "Lunch" },
            },
          },
        ]),
        dec([]),
        { content: "The draft is ready." },
      ]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(good.grade.pass).toBe(true);
    expect(good.calls[0].result).toBe("OK: mail.compose succeeded.");

    const bad = await runScenario(byId("tool-compose"), {
      engine: scripted([dec([]), { content: "The draft is ready." }]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(bad.grade.pass).toBe(false);
  });

  test("tool-no-overuse: answering 4 with NO tool passes; using a tool fails", async () => {
    const good = await runScenario(byId("tool-no-overuse"), {
      engine: scripted([dec([]), { content: "That's 4." }]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(good.grade.pass).toBe(true);

    const bad = await runScenario(byId("tool-no-overuse"), {
      engine: scripted([
        dec([
          {
            name: "tell_app",
            arguments: { app: "text", verb: "content", args: {} },
          },
        ]),
        dec([]),
        { content: "The answer is 4." },
      ]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(bad.grade.pass).toBe(false); // used a tool for trivial math
  });

  test("tool-continuation: second turn drives the open Mail app", async () => {
    const good = await runScenario(byId("tool-continuation"), {
      engine: scripted([
        // turn 1: "open Mail"
        dec([{ name: "open_app", arguments: { app: "mail" } }]),
        dec([]),
        { content: "Opened Mail." },
        // turn 2: draft a message in the open app
        dec([
          {
            name: "tell_app",
            arguments: {
              app: "mail",
              verb: "compose",
              args: { to: "bob@example.com", subject: "Hello" },
            },
          },
        ]),
        dec([]),
        { content: "The draft is ready." },
      ]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(good.grade.pass).toBe(true);
    expect(good.calls.map((call) => call.name)).toEqual(["open_app", "tell_app"]);
  });

  test("scorecard aggregates chat vs tool pass rates", () => {
    const runs = [
      { scenario: { tools: false }, result: { grade: { pass: true }, ms: 100 } },
      { scenario: { tools: false }, result: { grade: { pass: false }, ms: 200 } },
      { scenario: { tools: true }, result: { grade: { pass: true }, ms: 400 } },
    ];
    const s = scorecard(runs);
    expect(s.chatPass).toBe(0.5);
    expect(s.toolPass).toBe(1);
    expect(s.avgChatMs).toBe(150);
  });
});

function runWithCalls(calls: RunResult["calls"]): RunResult {
  return { calls, reply: "", ms: 0, steps: calls.length };
}

test("tool graders reject malformed records and partial nested mail arguments", () => {
  for (const args of [
    undefined,
    null,
    7,
    true,
    "mail",
    [],
    {},
    { app: "mail" },
    { app: "mail", verb: "compose" },
    { app: "mail", verb: "compose", args: null },
    { app: "mail", verb: "compose", args: [] },
    { app: "mail", verb: "compose", args: "alice@example.com Lunch" },
    { app: "mail", verb: "compose", args: { to: "alice@example.com" } },
  ]) {
    expect(
      byId("tool-compose").grade(
        runWithCalls([{ name: "tell_app", arguments: args, result: "OK" }]),
      ).pass,
    ).toBe(false);
  }
  for (const args of [undefined, null, [], 1, "hello", { notText: "goodbye" }]) {
    expect(
      byId("tool-write").grade(
        runWithCalls([
          { name: "open_app", arguments: { app: "text" }, result: "OK" },
          { name: "tell_app", arguments: { app: "text", verb: "insertText", args }, result: "OK" },
        ]),
      ).pass,
    ).toBe(false);
  }
  expect(
    byId("tool-write").grade(
      runWithCalls([
        { name: "open_app", arguments: { app: "text" }, result: "OK" },
        {
          name: "tell_app",
          arguments: { app: "text", verb: "insertText", args: { text: "hello world" } },
          result: "OK",
        },
      ]),
    ).pass,
  ).toBe(true);
});

test("simulated app membership does not coerce foreign values, while error interpolation keeps native hints and receiver", async () => {
  const hints: string[] = [];
  const foreign = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(foreign);
      hints.push(hint);
      return "mail";
    },
  };
  const execute = simulatedTools(["mail"]);
  expect((await execute({ name: "open_app", arguments: { app: foreign } })).result).toBe(
    'Error: no such app "mail".',
  );
  expect(hints).toEqual(["string"]);
  expect((await execute({ name: "list_open", arguments: {} })).result).toBe("[]");
  const expected: Array<[unknown, string]> = [
    [undefined, "undefined"],
    [null, "null"],
    [0, "0"],
    [false, "false"],
  ];
  for (const [app, text] of expected) {
    expect((await execute({ name: "open_app", arguments: { app } })).result).toBe(
      `Error: no such app "${text}".`,
    );
  }
  expect((await execute({ name: "open_app", arguments: null })).result).toBe(
    'Error: no such app "undefined".',
  );
});

test("simulated app getter reads preserve admission, storage and interpolation order", async () => {
  const reads: string[] = [];
  let appRead = 0;
  const printed = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(printed);
      reads.push(`coerce:${hint}`);
      return "printed";
    },
  };
  const args = {
    get app() {
      expect(this).toBe(args);
      reads.push("app");
      return ++appRead === 1 ? "mail" : appRead === 2 ? 7 : printed;
    },
  };
  const execute = simulatedTools(["mail"]);
  expect((await execute({ name: "open_app", arguments: args })).result).toBe("Opened printed.");
  expect(reads).toEqual(["app", "app", "app", "coerce:string"]);
  const open: unknown = JSON.parse((await execute({ name: "list_open", arguments: {} })).result);
  expect(open).toEqual([
    { app: 7, label: 7, windows: [{ id: "7:1", title: 7, minimized: false }] },
  ]);
});

test("simulated verb membership keeps native ToPropertyKey, including object-to-Symbol conversion order", async () => {
  const key = Symbol("custom verb");
  const events: string[] = [];
  let verbRead = 0;
  const coerced = {
    [Symbol.toPrimitive](hint: string) {
      expect(this).toBe(coerced);
      events.push(`coerce:${hint}`);
      return key;
    },
  };
  const verbs = { [key]: {} };
  const dictionary = {
    appId: "mail",
    get verbs() {
      events.push("dictionary");
      return verbs;
    },
  };
  const args = {
    get app() {
      expect(this).toBe(args);
      events.push("app");
      return "mail";
    },
    get verb() {
      expect(this).toBe(args);
      events.push("verb");
      return ++verbRead === 2 ? coerced : "custom";
    },
  };
  const execute = simulatedTools(["mail"], [dictionary]);
  expect((await execute({ name: "tell_app", arguments: args })).result).toBe(
    "OK: mail.custom succeeded.",
  );
  expect(events).toEqual([
    "app",
    "app",
    "verb",
    "verb",
    "dictionary",
    "coerce:string",
    "verb",
    "verb",
    "verb",
    "verb",
    "app",
    "verb",
  ]);
});

test("simulated tool coercion preserves thrown identity and native Symbol interpolation failure", async () => {
  const failure = { coercion: "failed" };
  const bad = {
    [Symbol.toPrimitive](): string {
      // Native coercion must preserve this deliberate non-Error oracle identity.
      // oxlint-disable-next-line typescript/only-throw-error
      throw failure;
    },
  };
  const execute = simulatedTools(["mail"]);
  expect(
    await execute({ name: "open_app", arguments: { app: bad } }).catch((error: unknown) => error),
  ).toBe(failure);
  expect(
    await execute({ name: "tell_app", arguments: { app: "mail", verb: bad } }).catch(
      (error: unknown) => error,
    ),
  ).toBe(failure);
  expect(
    await execute({ name: "open_app", arguments: { app: Symbol("mail") } }).catch(
      (error: unknown) => error,
    ),
  ).toBeInstanceOf(TypeError);
  expect(
    await execute({ name: "tell_app", arguments: { app: "mail", verb: Symbol("verb") } }).catch(
      (error: unknown) => error,
    ),
  ).toBeInstanceOf(TypeError);
});

test("a Symbol admitted by a changing app getter still throws during native list interpolation", async () => {
  let reads = 0;
  const stored = Symbol("stored app");
  const args = {
    get app() {
      reads++;
      return reads === 2 ? stored : "mail";
    },
  };
  const execute = simulatedTools(["mail"]);
  expect((await execute({ name: "open_app", arguments: args })).result).toBe("Opened mail.");
  expect(reads).toBe(3);
  expect(
    await execute({ name: "list_open", arguments: {} }).catch((error: unknown) => error),
  ).toBeInstanceOf(TypeError);
});
