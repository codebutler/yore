import { fixturePromise } from "../../sdk/std/testing/promise.ts";
// Harness for the tool-turn loop, driven by a SCRIPTED MOCK MODEL — no
// weights, nothing that runs them. The model's judgment can't be tested without a
// real one, but every bug this loop has actually had was in OUR code (dropping
// a legitimately-repeated call), and canned answers exercise all of it.

import { describe, expect, test } from "bun:test";
import type { LanguageModelRequest } from "../../sdk/system/language-models.ts";
import { conversation, runToolTurn } from "./tool-loop.ts";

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

// A mock model whose ask() returns the next scripted answer and records
// every request it received (so a test can assert on what the loop sent).
function mockModel(answers: string[]) {
  let i = 0;
  const requests: LanguageModelRequest[] = [];
  return {
    requests,
    ask: (request: LanguageModelRequest) =>
      fixturePromise(() => {
        requests.push(request);
        return answers[i++] ?? "";
      }),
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
) => JSON.stringify(obj); // a decision
const signal = () => new AbortController().signal;

describe("runToolTurn", () => {
  test("single call → executes, then replies; only the decision has a schema", async () => {
    const model = mockModel([
      dec([{ name: "open_app", arguments: { app: "calc" } }]),
      dec([]),
      "The calculator is open.",
    ]);
    const { calls, execToolCall } = recorder(() => "Opened calc.");
    const out = await runToolTurn("persona", [], { model, execToolCall, specs: SPECS }, signal());

    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
    expect(out.text).toBe("The calculator is open.");
    expect(out.lastToolResult).toBe("Opened calc.");
    expect(model.requests.map((request) => request.schema !== undefined)).toEqual([
      true,
      true,
      false,
    ]);
  });

  test("a legitimately REPEATED call is NOT deduped (calc 1+1 presses '1' twice)", async () => {
    const plan = [
      { name: "tell_app", arguments: { app: "calc", verb: "1" } },
      { name: "tell_app", arguments: { app: "calc", verb: "+" } },
      { name: "tell_app", arguments: { app: "calc", verb: "1" } }, // same as first — must still run
      { name: "tell_app", arguments: { app: "calc", verb: "=" } },
    ];
    const model = mockModel([dec(plan), dec([]), "2"]);
    const { calls, execToolCall } = recorder();
    await runToolTurn("p", [], { model, execToolCall, specs: SPECS }, signal());
    expect(calls.length).toBe(4); // all four, including BOTH "1" presses
    expect(calls.filter((c) => c.arguments.verb === "1").length).toBe(2);
  });

  test("identical whole plan two steps running → stops (no re-execute)", async () => {
    const plan = [{ name: "open_app", arguments: { app: "calc" } }];
    const model = mockModel([dec(plan), dec(plan), "done"]);
    const { calls, execToolCall } = recorder();
    await runToolTurn("p", [], { model, execToolCall, specs: SPECS }, signal());
    expect(calls.length).toBe(1); // executed once, the repeat is the stuck-loop stop
  });

  test("empty decision → no tools, reply only", async () => {
    const model = mockModel([dec([]), "Hello!"]);
    const { calls, execToolCall } = recorder();
    const out = await runToolTurn("p", [], { model, execToolCall, specs: SPECS }, signal());
    expect(calls).toEqual([]);
    expect(out.text).toBe("Hello!");
  });

  test("tool errors flow back as results and the loop still replies", async () => {
    const model = mockModel([
      dec([{ name: "tell_app", arguments: { app: "calc", verb: "bogus" } }]),
      dec([]),
      "That verb doesn't exist.",
    ]);
    const { execToolCall } = recorder(() => "Error: UNKNOWN_VERB");
    const out = await runToolTurn("p", [], { model, execToolCall, specs: SPECS }, signal());
    expect(out.lastToolResult).toBe("Error: UNKNOWN_VERB");
    expect(out.text).toBe("That verb doesn't exist.");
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
    const model = mockModel([dec(plan), dec([]), "Appended to both drafts."]);
    const { calls, execToolCall } = recorder(() => "OK: text.appendLine succeeded.");
    const out = await runToolTurn("p", [], { model, execToolCall, specs: SPECS }, signal());
    // Both calls execute (same verb, different window ≠ a duplicate) with the
    // selector intact — nothing in the loop strips or rewrites arguments.
    expect(calls.map((c) => c.arguments.window)).toEqual(["Draft 3", "Draft 1"]);
    expect(out.text).toBe("Appended to both drafts.");
  });
});

test("an answer of nothing is an empty reply, and runs no tool", async () => {
  const { calls, execToolCall } = recorder();
  const model = mockModel([]);
  const result = await runToolTurn("p", [], { model, execToolCall, specs: SPECS }, signal());
  expect(result.text).toBe("");
  expect(calls).toEqual([]);
});

test("a turn that is stopped says nothing, and one that fails says how", async () => {
  const { execToolCall } = recorder();
  const stop = new AbortController();
  const model = {
    ask: () => {
      stop.abort();
      return Promise.reject(stop.signal.reason as Error);
    },
  };
  const deps = { model, execToolCall, specs: SPECS };
  expect(await runToolTurn("p", [], deps, stop.signal)).toEqual({ text: "", lastToolResult: null });
  const broken = { ...deps, model: { ask: () => Promise.reject(new Error("out of memory")) } };
  await expect(runToolTurn("p", [], broken, signal())).rejects.toThrow("out of memory");
});

test("one that is stopped in the middle of a plan does not do the rest of it", async () => {
  const stop = new AbortController();
  const { calls, execToolCall } = recorder(() => {
    stop.abort();
    return "OK";
  });
  const call = { name: "open_app", arguments: { app: "calc" } };
  const model = mockModel([JSON.stringify([call, { ...call, arguments: { app: "clock" } }])]);
  await runToolTurn("P", [], { model, execToolCall, specs: SPECS }, stop.signal);
  expect(calls).toHaveLength(1);
});

test("two turns of one side after each other are one", () => {
  expect(
    conversation("s", [
      { role: "user", content: "a" },
      { role: "user", content: "b" },
      { role: "assistant", content: "c" },
    ]),
  ).toEqual([
    { role: "system", content: "s" },
    { role: "user", content: "a\n\nb" },
    { role: "assistant", content: "c" },
  ]);
});

test("what a tool read is in the log only when it is asked for", async () => {
  for (const logResults of [false, true]) {
    const said: unknown[] = [];
    const { execToolCall } = recorder(() => "a secret note");
    const answers = [JSON.stringify([{ name: "open_app", arguments: { app: "calc" } }]), "[]"];
    await runToolTurn(
      "P",
      [],
      {
        model: mockModel(answers),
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
