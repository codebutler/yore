import { expect, test } from "bun:test";
import type { ChatCompletionRequestNonStreaming } from "@mlc-ai/web-llm";
import type { EngineChatRequest, EngineChatResponse } from "./tool-loop.ts";
import { webLlmToolEngine } from "./webllm-tool-engine.ts";

test("native adapter preserves request, promise, response and method receivers", async () => {
  const response: EngineChatResponse = { choices: [{ message: { content: null } }] };
  const completion = Promise.resolve(response);
  const native = {
    interrupted: 0,
    chat: {
      completions: {
        received: [] as ChatCompletionRequestNonStreaming[],
        create(request: ChatCompletionRequestNonStreaming) {
          this.received.push(request);
          return completion;
        },
      },
    },
    interruptGenerate() {
      this.interrupted++;
    },
  };
  const adapted = webLlmToolEngine(native);
  const request = {
    messages: [
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { id: "call1", type: "function", function: { name: "open_app", arguments: "{}" } },
        ],
      },
    ],
  };
  const pending = adapted.chat.completions.create(request);
  expect(pending).toBe(completion);
  expect(native.chat.completions.received[0]).toBe(request);
  expect(await pending).toBe(response);
  adapted.interruptGenerate?.();
  expect(native.interrupted).toBe(1);
});

test("native adapter rejects invalid protocol fields without repairing portable responses", async () => {
  let invoked = 0;
  const adapted = webLlmToolEngine({
    chat: {
      completions: {
        create() {
          invoked++;
          return Promise.resolve({});
        },
      },
    },
  });
  const streaming = { messages: [{ role: "user", content: "hi" }], stream: true };
  const invalid: EngineChatRequest[] = [
    { messages: [{ role: "unknown", content: "hi" }] },
    { messages: [{ role: "tool", content: "result" }] },
    {
      messages: [
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "call1", function: { name: "open_app", arguments: "{}" } }],
        },
      ],
    },
    {
      messages: [],
      tools: [{ type: "unknown", function: { name: "tool", description: "", parameters: {} } }],
    },
    { messages: [], response_format: { type: "unknown" } },
    { messages: [], tool_choice: "unknown" },
    streaming,
  ];
  for (const request of invalid) {
    const result = await adapted.chat.completions.create(request).catch((error: unknown) => error);
    expect(result).toBeInstanceOf(TypeError);
  }
  expect(invoked).toBe(0);
  // The missing-type call remains untouched, available to portable mock engines.
  expect(invalid[2]?.messages[0]?.tool_calls?.[0]).toEqual({
    id: "call1",
    function: { name: "open_app", arguments: "{}" },
  });
});

test("native adapter preserves the original generation rejection", async () => {
  const failure = new Error("generation failed");
  const completion = Promise.reject(failure);
  const adapted = webLlmToolEngine({
    chat: {
      completions: {
        create() {
          return completion;
        },
      },
    },
  });
  const pending = adapted.chat.completions.create({ messages: [] });
  expect(pending).toBe(completion);
  expect(await pending.catch((error: unknown) => error)).toBe(failure);
});
