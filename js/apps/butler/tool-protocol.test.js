import { describe, expect, test } from "bun:test";
import {
  buildReplyPrompt,
  buildToolCallSchema,
  buildToolDecisionPrompt,
  formatToolResults,
  parseToolCalls,
} from "./tool-protocol.js";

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
  test("array of {name(enum), arguments(object)} — the grammar seam", () => {
    const s = buildToolCallSchema(SPECS);
    expect(s.type).toBe("array");
    expect(s.items.type).toBe("object");
    expect(s.items.required).toEqual(["name", "arguments"]);
    // name is locked to the real tool set so the model can't invent one.
    expect(s.items.properties.name.enum).toEqual(["open_app", "get_time"]);
    expect(s.items.properties.arguments.type).toBe("object");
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
    // The chat persona must NOT leak into the router — that biases small
    // models toward chatting instead of calling tools.
    expect(p).not.toContain("friendly chatbot");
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
