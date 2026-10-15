// Proves the eval PIPELINE headless (mock engine → tool loop → simulated tools
// → grader). The real model inference needs a GPU; this pins that a correct
// model response scores pass and a wrong one scores fail, so when the browser
// runner reports numbers, the scoring behind them is trusted.

import { describe, expect, test } from "bun:test";
import { SCENARIOS, simulatedTools } from "./suite.ts";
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
        create: async () => ({ choices: [{ message: messages[i++] ?? { content: "" } }] }),
      },
    },
  };
}
const dec = (o: { name: string; arguments: Record<string, unknown> }[]) => ({
  content: JSON.stringify(o),
});
const byId = (id: string) => SCENARIOS.find((s) => s.id === id);

describe("eval suite grading", () => {
  test("simulated app catalog excludes retired Calc and exposes live Mail verbs", async () => {
    const execute = simulatedTools(
      ["mail", "text"],
      [{ appId: "mail", verbs: { compose: { args: { to: "string" } } } }],
    );
    expect((await execute({ name: "open_app", arguments: { app: "calc" } })).result).toContain(
      "no such app",
    );
    const dictionary = JSON.parse(
      (await execute({ name: "list_app_dictionary", arguments: {} })).result,
    );
    expect(dictionary.apps[0].verbs.compose).toBeDefined();
    expect(
      (await execute({ name: "tell_app", arguments: { app: "mail", verb: "invented" } })).result,
    ).toContain("no such verb");
    await execute({ name: "open_app", arguments: { app: "mail" } });
    expect(JSON.parse((await execute({ name: "list_open", arguments: {} })).result)[0].app).toBe(
      "mail",
    );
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
