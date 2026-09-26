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
const dec = (
  o:
    | { name: string; arguments: { app: string; verb: string; args: { expression: string } } }[]
    | { name: string; arguments: { app: string } }[],
) => ({ content: JSON.stringify(o) });
const byId = (id: string) => SCENARIOS.find((s) => s.id === id);

describe("eval suite grading", () => {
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

  test("tool-compute: driving calc + reporting 56 passes; head-math fails", async () => {
    const good = await runScenario(byId("tool-compute"), {
      engine: scripted([
        dec([
          {
            name: "tell_app",
            arguments: { app: "calc", verb: "evaluate", args: { expression: "7*8" } },
          },
        ]),
        dec([]),
        { content: "The calculator shows 56." },
      ]),
      execToolCall: simulatedTools(), // computes 7*8 = 56
      specs: SPECS,
    });
    expect(good.grade.pass).toBe(true);
    expect(good.calls[0].result).toBe("56"); // simulated calc actually computed it

    const bad = await runScenario(byId("tool-compute"), {
      engine: scripted([dec([]), { content: "It's 56." }]), // answered in head, no tool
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
            arguments: { app: "calc", verb: "evaluate", args: { expression: "2+2" } },
          },
        ]),
        dec([]),
        { content: "The calculator shows 4." },
      ]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(bad.grade.pass).toBe(false); // used a tool for trivial math
  });

  test("tool-continuation: second turn drives the open calc", async () => {
    const good = await runScenario(byId("tool-continuation"), {
      engine: scripted([
        // turn 1: "open the calculator"
        dec([{ name: "open_app", arguments: { app: "calc" } }]),
        dec([]),
        { content: "Opened the calculator." },
        // turn 2: "what's 10 plus 5 on it?"
        dec([
          {
            name: "tell_app",
            arguments: { app: "calc", verb: "evaluate", args: { expression: "10+5" } },
          },
        ]),
        dec([]),
        { content: "It shows 15." },
      ]),
      execToolCall: simulatedTools(),
      specs: SPECS,
    });
    expect(good.grade.pass).toBe(true);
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
