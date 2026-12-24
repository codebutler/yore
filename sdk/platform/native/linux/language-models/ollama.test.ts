import { afterAll, expect, test } from "bun:test";
import { createOllama, ollamaAddress } from "./ollama.ts";

const asked: { path: string; body: unknown }[] = [];
let answer = "hello";
// An Ollama of a few models: one that talks, one for a search, and one that
// its maker's servers run.
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const path = new URL(request.url).pathname;
    const body: unknown = request.method === "POST" ? await request.json() : null;
    asked.push({ path, body });
    if (path === "/api/tags")
      return Response.json({
        models: [
          { name: "llama3:latest", digest: "a", size: 5 },
          { name: "embed:latest", digest: "b", size: 1 },
          { name: "big:cloud", digest: "c", remote_host: "https://ollama.com" },
        ],
      });
    if (path === "/api/show")
      return Response.json({
        capabilities: JSON.stringify(body).includes("embed") ? ["embedding"] : ["completion"],
      });
    return Response.json({ message: { content: answer } });
  },
});
afterAll(() => server.stop(true));
const address = `http://127.0.0.1:${String(server.port)}`;

test("the models of an Ollama that talk are listed, and only those that run here", async () => {
  const ollama = createOllama(address);
  expect(await ollama.list()).toEqual([
    { id: "ollama:llama3:latest", label: "llama3", note: "Ollama", bytes: 5 },
  ]);
  expect(ollama.missing("ollama:llama3:latest")).toBeNull();
  expect(ollama.missing("ollama:gone:latest")).toContain("no longer has gone:latest");
  expect(ollama.missing("qwen3-0.6b")).toBeNull();
});

test("a schema is Ollama's format, and nothing is thought aloud", async () => {
  const model = await createOllama(address).open("ollama:llama3:latest", 4096);
  answer = "[]";
  const schema = { type: "array" };
  expect(await model.ask({ messages: [{ role: "user", content: "x" }], schema })).toBe("[]");
  expect(asked.at(-1)?.body).toMatchObject({
    model: "llama3:latest",
    format: schema,
    think: false,
    options: { num_ctx: 4096 },
  });
});

test("an Ollama that does not run has no models, and says so of its own", async () => {
  const none = createOllama("http://127.0.0.1:9");
  expect(await none.list()).toEqual([]);
  expect(none.missing("ollama:llama3:latest")).toContain("Ollama is not running");
});

test("only the Ollama of this computer is asked", () => {
  expect(ollamaAddress(undefined)).toBe("http://127.0.0.1:11434");
  expect(ollamaAddress("0.0.0.0")).toBe("http://127.0.0.1:11434");
  expect(ollamaAddress("localhost:5000")).toBe("http://127.0.0.1:5000");
  expect(ollamaAddress("http://[::1]:7")).toBe("http://[::1]:7");
  expect(ollamaAddress("192.168.1.4:11434")).toBeNull();
  expect(ollamaAddress("https://ollama.example")).toBeNull();
});
