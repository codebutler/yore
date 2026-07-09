import { describe, expect, test } from "bun:test";
import {
  buildToolSystemPrompt,
  familyOf,
  parseToolCalls,
  toolResultMessages,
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

describe("familyOf", () => {
  test("maps Butler's picker models", () => {
    expect(familyOf("Llama-3.2-3B-Instruct-q4f16_1-MLC")).toBe("llama");
    expect(familyOf("Llama-3.2-1B-Instruct-q4f16_1-MLC")).toBe("llama");
    expect(familyOf("Qwen2.5-3B-Instruct-q4f16_1-MLC")).toBe("hermes");
    expect(familyOf("Qwen3-0.6B-q4f16_1-MLC")).toBe("hermes");
    expect(familyOf("Hermes-3-Llama-3.2-3B-q4f16_1-MLC")).toBe("hermes");
  });

  test("unknown models default to hermes (the common convention)", () => {
    expect(familyOf("SomeFuture-2B-MLC")).toBe("hermes");
  });
});

describe("buildToolSystemPrompt", () => {
  test("hermes: persona first, then the Qwen-template tools section", () => {
    const p = buildToolSystemPrompt("hermes", "You are B.U.T.L.E.R.", SPECS);
    expect(p.startsWith("You are B.U.T.L.E.R.")).toBe(true);
    expect(p).toContain("<tools>");
    expect(p).toContain('"type":"function"');
    expect(p).toContain('"name":"open_app"');
    expect(p).toContain("<tool_call>");
    // No competing persona from the old provider protocol.
    expect(p).not.toContain("helpful AI assistant");
    expect(p).not.toContain("```tool");
  });

  test("llama: persona first, then Meta's format instruction + function JSON", () => {
    const p = buildToolSystemPrompt("llama", "You are B.U.T.L.E.R.", SPECS);
    expect(p.startsWith("You are B.U.T.L.E.R.")).toBe(true);
    expect(p).toContain('{"name": function name, "parameters":');
    expect(p).toContain('"name":"open_app"');
    expect(p).not.toContain("<tools>");
    expect(p).not.toContain("```tool");
  });
});

describe("parseToolCalls — hermes", () => {
  test("single call, no prose", () => {
    const { calls, prose } = parseToolCalls(
      "hermes",
      '<tool_call>\n{"name": "open_app", "arguments": {"app": "calc"}}\n</tool_call>',
    );
    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
    expect(prose).toBe("");
  });

  test("prose around the call is kept as prose", () => {
    const { calls, prose } = parseToolCalls(
      "hermes",
      'Sure, opening it!\n<tool_call>{"name":"open_app","arguments":{"app":"calc"}}</tool_call>',
    );
    expect(calls.length).toBe(1);
    expect(prose).toBe("Sure, opening it!");
  });

  test("multiple calls", () => {
    const { calls } = parseToolCalls(
      "hermes",
      '<tool_call>{"name":"get_time","arguments":{}}</tool_call>\n' +
        '<tool_call>{"name":"open_app","arguments":{"app":"calc"}}</tool_call>',
    );
    expect(calls.map((c) => c.name)).toEqual(["get_time", "open_app"]);
  });

  test("dangling open tag from truncated generation still parses", () => {
    const { calls, prose } = parseToolCalls(
      "hermes",
      'On it.\n<tool_call>\n{"name": "open_app", "arguments": {"app": "calc"}}',
    );
    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
    expect(prose).toBe("On it.");
  });

  test("unparseable block is stripped, not shown to the user", () => {
    const { calls, prose } = parseToolCalls("hermes", "Hi!\n<tool_call>not json</tool_call>");
    expect(calls).toEqual([]);
    expect(prose).toBe("Hi!");
  });

  test("stringified arguments are unpacked", () => {
    const { calls } = parseToolCalls(
      "hermes",
      '<tool_call>{"name":"open_app","arguments":"{\\"app\\":\\"calc\\"}"}</tool_call>',
    );
    expect(calls[0].arguments).toEqual({ app: "calc" });
  });

  test("plain reply passes through untouched", () => {
    const { calls, prose } = parseToolCalls("hermes", "The capital of France is Paris.");
    expect(calls).toEqual([]);
    expect(prose).toBe("The capital of France is Paris.");
  });
});

describe("parseToolCalls — llama", () => {
  test("whole-message JSON call (Meta's instructed shape)", () => {
    const { calls, prose } = parseToolCalls(
      "llama",
      '{"name": "open_app", "parameters": {"app": "calc"}}',
    );
    expect(calls).toEqual([{ name: "open_app", arguments: { app: "calc" } }]);
    expect(prose).toBe("");
  });

  test("accepts arguments key too", () => {
    const { calls } = parseToolCalls("llama", '{"name": "get_time", "arguments": {}}');
    expect(calls).toEqual([{ name: "get_time", arguments: {} }]);
  });

  test("markdown-fenced call is unwrapped", () => {
    const { calls } = parseToolCalls(
      "llama",
      '```json\n{"name": "open_app", "parameters": {"app": "calc"}}\n```',
    );
    expect(calls.length).toBe(1);
  });

  test("array of calls", () => {
    const { calls } = parseToolCalls(
      "llama",
      '[{"name":"get_time","parameters":{}},{"name":"open_app","parameters":{"app":"calc"}}]',
    );
    expect(calls.map((c) => c.name)).toEqual(["get_time", "open_app"]);
  });

  test("prose with an embedded call splits both out", () => {
    const { calls, prose } = parseToolCalls(
      "llama",
      'Let me open that for you. {"name": "open_app", "parameters": {"app": "calc"}}',
    );
    expect(calls.length).toBe(1);
    expect(prose).toBe("Let me open that for you.");
  });

  test("plain prose is not mistaken for a call", () => {
    const { calls, prose } = parseToolCalls("llama", "I can open apps for you — just ask!");
    expect(calls).toEqual([]);
    expect(prose).toBe("I can open apps for you — just ask!");
  });

  test("JSON that is not a tool call stays prose", () => {
    const text = 'Here is some data: {"foo": 1}';
    const { calls, prose } = parseToolCalls("llama", text);
    expect(calls).toEqual([]);
    expect(prose).toBe(text);
  });
});

describe("toolResultMessages", () => {
  test("hermes: one user turn with <tool_response> blocks", () => {
    const msgs = toolResultMessages("hermes", [
      { name: "open_app", result: "Opened calc." },
      { name: "get_time", result: "Tue Jul 08 2003" },
    ]);
    expect(msgs.length).toBe(1);
    expect(msgs[0].role).toBe("user");
    expect(msgs[0].content).toBe(
      "<tool_response>\nOpened calc.\n</tool_response>\n<tool_response>\nTue Jul 08 2003\n</tool_response>",
    );
  });

  test("llama: single result → one tool turn with the bare result", () => {
    const msgs = toolResultMessages("llama", [{ name: "open_app", result: "Opened calc." }]);
    expect(msgs).toEqual([{ role: "tool", content: "Opened calc." }]);
  });

  test("llama: multiple results collapse into ONE tool turn (never consecutive tool messages)", () => {
    const msgs = toolResultMessages("llama", [
      { name: "get_time", result: "Tue Jul 08 2003" },
      { name: "open_app", result: "Opened calc." },
    ]);
    expect(msgs.length).toBe(1);
    expect(msgs[0].role).toBe("tool");
    expect(JSON.parse(msgs[0].content)).toEqual([
      { name: "get_time", result: "Tue Jul 08 2003" },
      { name: "open_app", result: "Opened calc." },
    ]);
  });
});
