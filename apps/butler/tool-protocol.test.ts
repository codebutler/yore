import { describe, expect, test } from "bun:test";
import {
  buildReplyPrompt,
  buildToolCallSchema,
  buildToolDecisionPrompt,
  formatToolResults,
  parseToolCalls,
} from "./tool-protocol.ts";

const SPECS = [
  {
    name: "open_app",
    description: "Launch a pc app by id.",
    parameters: {
      type: "object",
      properties: { app: { type: "string" } },
      required: ["app"],
    },
  },
  {
    name: "get_time",
    description: "Current time.",
    parameters: { type: "object", properties: {} },
  },
];

describe("buildToolCallSchema", () => {
  test("array of per-tool anyOf branches — the grammar seam", () => {
    const s = buildToolCallSchema(SPECS);
    expect(s.type).toBe("array");
    const branches = s.items.anyOf;
    expect(branches.length).toBe(2);
    // Each branch locks name to ONE tool and arguments to that tool's schema.
    const open = branches.find((b) => b.properties.name.enum[0] === "open_app");
    expect(open.required).toEqual(["name", "arguments"]);
    expect(open.additionalProperties).toBe(false);
    // arguments carries the tool's own properties + additionalProperties:false
    // so a mangled/extra key (Qwen's "app: ") can't pass the grammar.
    expect(open.properties.arguments).toMatchObject({
      properties: { app: { type: "string" } },
    });
    expect(open.properties.arguments.additionalProperties).toBe(false);
    expect(open.properties.arguments.required).toEqual(["app"]);
  });

  test("no-arg tool → empty-object arguments schema, no extra keys", () => {
    const s = buildToolCallSchema(SPECS);
    const time = s.items.anyOf.find((b) => b.properties.name.enum[0] === "get_time");
    expect(time.properties.arguments.additionalProperties).toBe(false);
  });

  test("is JSON-serializable (it's handed to XGrammar as a schema)", () => {
    expect(() => JSON.stringify(buildToolCallSchema(SPECS))).not.toThrow();
  });
});

describe("buildToolDecisionPrompt", () => {
  test("focused router — the tool catalog + JSON-array instruction, NO chat persona", () => {
    const p = buildToolDecisionPrompt(SPECS);
    expect(p).toContain("tool-dispatch");
    expect(p).toContain("open_app: Launch a pc app by id.");
    expect(p).toContain("get_time: Current time.");
    expect(p).toContain("JSON");
    expect(p).toContain("[]");
    // Few-shot examples built from the real tools drive the call rate on
    // small models far more than instructions alone.
    expect(p).toContain("Examples:");
    expect(p).toContain('[{"name":"open_app","arguments":{"app":"calc"}}]');
    expect(p).toContain('[{"name":"get_time","arguments":{}}]');
    // The chat persona must NOT leak into the router — that biases small
    // models toward chatting instead of calling tools.
    expect(p).not.toContain("friendly chatbot");
  });

  test("answers directly without tools when it can (anti-overuse)", () => {
    const p = buildToolDecisionPrompt(SPECS);
    expect(p).toContain("Answer directly WITHOUT tools");
  });

  test("inlines the app verb catalog so tell_app verbs can't be invented", () => {
    const p = buildToolDecisionPrompt(SPECS, { appVerbs: "calc: press(key), display, clear" });
    expect(p).toContain("App verbs for tell_app");
    expect(p).toContain("calc: press(key), display, clear");
    expect(p).toContain("Standard Suite");
    // Omitted cleanly when no catalog is supplied.
    expect(buildToolDecisionPrompt(SPECS)).not.toContain("App verbs for tell_app");
  });

  test("lists already-open apps so it doesn't re-open them", () => {
    const p = buildToolDecisionPrompt(SPECS, { runningApps: "calc, mail" });
    expect(p).toContain("Already open — the user is WORKING");
    expect(p).toContain("calc, mail");
    // No running-apps list injected when none are open.
    expect(buildToolDecisionPrompt(SPECS)).not.toContain("calc, mail");
    // No per-family output syntax — the grammar enforces the shape.
    expect(p).not.toContain("<tool_call>");
    expect(p).not.toContain("```tool");
  });
});

describe("buildReplyPrompt", () => {
  test("no tools used → plain persona (identical to tools-off chat)", () => {
    expect(buildReplyPrompt("You are B.", false)).toBe("You are B.");
  });

  test("tools used → persona + speak-plainly nudge, no JSON", () => {
    const p = buildReplyPrompt("You are B.", true);
    expect(p.startsWith("You are B.")).toBe(true);
    expect(p).toContain("plain words");
    expect(p).toContain("Do not output JSON");
  });
});

describe("parseToolCalls", () => {
  test("grammar-constrained array parses straight through", () => {
    const calls = parseToolCalls(
      '[{"name":"get_time","arguments":{}},{"name":"open_app","arguments":{"app":"calc"}}]',
    );
    expect(calls).toEqual([
      { name: "get_time", arguments: {} },
      { name: "open_app", arguments: { app: "calc" } },
    ]);
  });

  test("empty array (the model's 'no tool needed' answer)", () => {
    expect(parseToolCalls("[]")).toEqual([]);
  });

  test("single call", () => {
    expect(parseToolCalls('[{"name":"open_app","arguments":{"app":"calc"}}]')).toEqual([
      { name: "open_app", arguments: { app: "calc" } },
    ]);
  });

  test("non-object arguments are coerced to {}", () => {
    expect(parseToolCalls('[{"name":"get_time","arguments":null}]')).toEqual([
      { name: "get_time", arguments: {} },
    ]);
  });

  test("items without a name are dropped", () => {
    expect(parseToolCalls('[{"arguments":{}},{"name":"get_time","arguments":{}}]')).toEqual([
      { name: "get_time", arguments: {} },
    ]);
  });

  test("non-array / unparseable → no calls (schema precludes this at runtime)", () => {
    expect(parseToolCalls("not json")).toEqual([]);
    expect(parseToolCalls('{"name":"open_app"}')).toEqual([]);
  });
});

describe("formatToolResults", () => {
  test("plain 'Result of <name>: <result>' lines, role-agnostic", () => {
    const block = formatToolResults([
      { name: "open_app", result: "Opened calc." },
      { name: "get_time", result: "Tue Jul 08 2003" },
    ]);
    expect(block).toBe("Result of open_app: Opened calc.\nResult of get_time: Tue Jul 08 2003");
    expect(block).not.toContain("<tool_response>");
  });
});
