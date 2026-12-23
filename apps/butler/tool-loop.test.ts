import { fixturePromise } from "../../sdk/std/testing/promise.ts";
// Harness for the tool-turn loop, driven by a SCRIPTED MOCK ENGINE — no
// WebGPU, no weights, no model. The model's judgment can't be tested without a
// GPU, but every bug this loop has actually had was in OUR code (dropping a
// legitimately-repeated call, passing the grammar schema as an object instead
// of a string, not stripping <think>, mis-threading the native tool loop), and
// a canned engine exercises all of it. Each test below pins one of those.

import { describe, expect, test } from "bun:test";
import { runGrammarToolTurn, runNativeToolTurn, type EngineChatRequest } from "./tool-loop.ts";

const SPECS = [
  {
    name: "open_app",
    description: "Launch an app.",
    parameters: { type: "object", properties: { app: { type: "string" } }, required: ["app"] },
  },
  {
    name: "tell_app",
    description: "Drive an app.",
    parameters: {
      type: "object",
      properties: { app: { type: "string" }, verb: { type: "string" } },
    },
  },
];

// A mock engine whose create() returns the next scripted message and records
// every request it received (so a test can assert on what the loop sent).
function mockEngine(
  messages: (
    | {
        content: string;
        tool_calls: { id: string; function: { name: string; arguments: string } }[];
      }
    | { content: string; tool_calls?: undefined }
  )[],
) {
  let i = 0;
  const requests: EngineChatRequest[] = [];
  return {
    requests,
    chat: {
      completions: {
        create: (req: EngineChatRequest) => {
          return fixturePromise(() => {
            requests.push(req);
            const msg = messages[i++] ?? { content: "" };
            return { choices: [{ message: msg }] };
          });
        },
      },
    },
  };
}

// Records executed calls; returns a canned result per call.
function recorder(
  resultFor: (call: { name: string; arguments: Record<string, unknown> }) => string = () => "OK",
) {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  const execToolCall = (call: { name: string; arguments: object }) => {
    return fixturePromise(() => {
      const entry = { name: call.name, arguments: call.arguments as Record<string, unknown> };
      calls.push(entry);
      return { name: call.name, result: resultFor(entry) };
    });
  };
  return { calls, execToolCall };
}

const dec = (
  obj: {
    name: string;
    arguments: { app: string; verb?: string; args?: object; window?: string };
  }[],
) => ({
  content: JSON.stringify(obj),
}); // a decision message
const signal = () => new AbortController().signal;

describe("runGrammarToolTurn", () => {
  test("single call → executes, then replies; schema is passed as a STRING", async () => {
    const engine = mockEngine([
      dec([{ name: "open_app", arguments: { app: "calc" } }]),
      dec([]),
      { content: "The calculator is open." },
    ]);
    const { calls, execToolCall } = recorder(() => "Opened calc.");
    const out = await runGrammarToolTurn(
      "persona",
      [],
      { engine, execToolCall, specs: SPECS },
      signal(),
    );

    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
    expect(out.text).toBe("The calculator is open.");
    expect(out.lastToolResult).toBe("Opened calc.");
    // Regression: WebLLM's compileJSONSchema throws on an object — must be a string.
    expect(typeof engine.requests[0].response_format?.schema).toBe("string");
    expect(engine.requests[0].response_format?.type).toBe("json_object");
  });

  test("a legitimately REPEATED call is NOT deduped (calc 1+1 presses '1' twice)", async () => {
    const plan = [
      { name: "tell_app", arguments: { app: "calc", verb: "1" } },
      { name: "tell_app", arguments: { app: "calc", verb: "+" } },
      { name: "tell_app", arguments: { app: "calc", verb: "1" } }, // same as first — must still run
      { name: "tell_app", arguments: { app: "calc", verb: "=" } },
    ];
    const engine = mockEngine([dec(plan), dec([]), { content: "2" }]);
    const { calls, execToolCall } = recorder();
    await runGrammarToolTurn("p", [], { engine, execToolCall, specs: SPECS }, signal());
    expect(calls.length).toBe(4); // all four, including BOTH "1" presses
    expect(calls.filter((c) => c.arguments.verb === "1").length).toBe(2);
  });

  test("<think> block before the decision JSON still parses (not read as [])", async () => {
    const engine = mockEngine([
      { content: '<think>\n\n</think>\n[{"name":"open_app","arguments":{"app":"calc"}}]' },
      dec([]),
      { content: "done" },
    ]);
    const { calls, execToolCall } = recorder();
    await runGrammarToolTurn("p", [], { engine, execToolCall, specs: SPECS }, signal());
    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
  });

  test("identical whole plan two steps running → stops (no re-execute)", async () => {
    const plan = [{ name: "open_app", arguments: { app: "calc" } }];
    const engine = mockEngine([dec(plan), dec(plan), { content: "done" }]);
    const { calls, execToolCall } = recorder();
    await runGrammarToolTurn("p", [], { engine, execToolCall, specs: SPECS }, signal());
    expect(calls.length).toBe(1); // executed once, the repeat is the stuck-loop stop
  });

  test("empty decision → no tools, reply only", async () => {
    const engine = mockEngine([dec([]), { content: "Hello!" }]);
    const { calls, execToolCall } = recorder();
    const out = await runGrammarToolTurn("p", [], { engine, execToolCall, specs: SPECS }, signal());
    expect(calls).toEqual([]);
    expect(out.text).toBe("Hello!");
  });

  test("tool errors flow back as results and the loop still replies", async () => {
    const engine = mockEngine([
      dec([{ name: "tell_app", arguments: { app: "calc", verb: "bogus" } }]),
      dec([]),
      { content: "That verb doesn't exist." },
    ]);
    const { execToolCall } = recorder(() => "Error: UNKNOWN_VERB");
    const out = await runGrammarToolTurn("p", [], { engine, execToolCall, specs: SPECS }, signal());
    expect(out.lastToolResult).toBe("Error: UNKNOWN_VERB");
    expect(out.text).toBe("That verb doesn't exist.");
  });
});

describe("runNativeToolTurn", () => {
  test("drives the OpenAI tool_calls loop and threads role:'tool' results", async () => {
    const engine = mockEngine([
      {
        content: "",
        tool_calls: [{ id: "c1", function: { name: "open_app", arguments: '{"app":"calc"}' } }],
      },
      { content: "Opened the calculator." },
    ]);
    const { calls, execToolCall } = recorder(() => "Opened calc.");
    const out = await runNativeToolTurn(
      "persona",
      [],
      { engine, execToolCall, specs: SPECS },
      signal(),
    );

    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
    expect(out.text).toBe("Opened the calculator.");
    // Native path passes `tools` + tool_choice, never a grammar schema.
    expect(engine.requests[0].tools?.[0].function.name).toBe("open_app");
    expect(engine.requests[0].tool_choice).toBe("auto");
    expect(engine.requests[0].response_format).toBeUndefined();
    // The executed result is fed back as a role:"tool" message keyed by id.
    const toolMsg = engine.requests[1].messages.find((m: { role: string }) => m.role === "tool");
    expect(toolMsg).toMatchObject({ tool_call_id: "c1", content: "Opened calc." });
  });
});

// issue #440 — the loop must pass a window-targeted tell_app through intact:
// the `window` selector is an ordinary argument, and repeating the same verb
// against DIFFERENT windows is a distinct plan (not a stuck loop).
describe("windowed tell_app (issue #440)", () => {
  test("the window selector rides the call arguments through to execution", async () => {
    const plan = [
      {
        name: "tell_app",
        arguments: { app: "text", verb: "appendLine", args: { text: "hi" }, window: "Draft 3" },
      },
      {
        name: "tell_app",
        arguments: { app: "text", verb: "appendLine", args: { text: "hi" }, window: "Draft 1" },
      },
    ];
    const engine = mockEngine([dec(plan), dec([]), { content: "Appended to both drafts." }]);
    const { calls, execToolCall } = recorder(() => "OK: text.appendLine succeeded.");
    const out = await runGrammarToolTurn("p", [], { engine, execToolCall, specs: SPECS }, signal());
    // Both calls execute (same verb, different window ≠ a duplicate) with the
    // selector intact — nothing in the loop strips or rewrites arguments.
    expect(calls.map((c) => c.arguments.window)).toEqual(["Draft 3", "Draft 1"]);
    expect(out.text).toBe("Appended to both drafts.");
  });
});

for (const response of [null, undefined, {}, { choices: [] }, { choices: [{}] }]) {
  test(`partial engine reply ${JSON.stringify(response)} retains empty-reply handling`, async () => {
    const engine = { chat: { completions: { create: () => Promise.resolve(response) } } };
    for (const run of [runGrammarToolTurn, runNativeToolTurn]) {
      const { calls, execToolCall } = recorder();
      const result = await run("persona", [], { engine, execToolCall, specs: SPECS }, signal());
      expect(result.text).toBe("");
      expect(calls).toEqual([]);
    }
  });
}

test("what a tool read is in the log only when it is asked for", async () => {
  for (const logResults of [false, true]) {
    const said: unknown[] = [];
    const { execToolCall } = recorder(() => "a secret note");
    const answers = [JSON.stringify([{ name: "open_app", arguments: { app: "calc" } }]), "[]"];
    await runGrammarToolTurn(
      "P",
      [],
      {
        engine: mockEngine(answers.map((content) => ({ content }))),
        execToolCall,
        specs: SPECS,
        log: (...words) => said.push(...words),
        logResults,
      },
      signal(),
    );
    expect(JSON.stringify(said).includes("a secret note")).toBe(logResults);
    expect(JSON.stringify(said)).toContain("open_app");
  }
});
