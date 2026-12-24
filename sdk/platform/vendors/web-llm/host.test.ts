import { expect, test } from "bun:test";
import { askWebLlm, type AnsweringEngine } from "./host.ts";

function engine(content: string) {
  const requests: unknown[] = [];
  let interrupted = 0;
  const made: AnsweringEngine = {
    chat: {
      completions: {
        create(request) {
          requests.push(request);
          return Promise.resolve({ choices: [{ message: { content } }] });
        },
      },
    },
    interruptGenerate: () => interrupted++,
  };
  return { made, requests, interrupted: () => interrupted };
}
const messages = [{ role: "user" as const, content: "open Mail" }];

test("the schema goes to WebLLM as a string: its grammar compiler throws on an object", async () => {
  const { made, requests } = engine("[]");
  await askWebLlm(made, "Llama-3.2-3B-Instruct-q4f16_1-MLC", {
    messages,
    schema: { type: "array" },
  });
  expect(requests[0]).toEqual({
    messages,
    response_format: { type: "json_object", schema: '{"type":"array"}' },
  });
});

test("a Qwen 3 is told not to think, and what it thought anyway is no answer", async () => {
  const { made, requests } = engine("<think>\n\n</think>\n[]");
  expect(await askWebLlm(made, "Qwen3-0.6B-q4f16_1-MLC", { messages })).toBe("[]");
  expect(requests[0]).toMatchObject({ extra_body: { enable_thinking: false } });
});

test("a stopped answer interrupts the engine, and is none", async () => {
  const { made, interrupted } = engine("half an ans");
  const stop = new AbortController();
  const answer = askWebLlm(made, "any", { messages }, stop.signal);
  stop.abort();
  await expect(answer).rejects.toThrow();
  expect(interrupted()).toBe(1);
});
