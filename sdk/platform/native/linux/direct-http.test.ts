import { afterAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askDirectly } from "./direct-http.ts";
import { createOllama } from "./language-models/ollama.ts";

// The proxy of the user's session: whatever comes to it has left the computer.
const heard: string[] = [];
const proxy = Bun.listen({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    data(socket, data) {
      heard.push(data.toString());
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}");
    },
  },
});
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/on") return new Response(null, { status: 302, headers: { Location: "/" } });
    if (pathname === "/long") return new Response("x".repeat(5000));
    if (pathname === "/never") return new Promise<Response>(() => {});
    return Response.json({ message: { content: await request.text() } });
  },
});
const folder = mkdtempSync(join(tmpdir(), "dh-"));
const socket = join(folder, "s");
const beside = Bun.serve({ unix: socket, fetch: () => new Response("beside") });
const address = `http://127.0.0.1:${String(server.port)}`;

const NAMES = ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY", "all_proxy", "ALL_PROXY"];
const ELSE = ["no_proxy", "NO_PROXY"];
const before = new Map([...NAMES, ...ELSE].map((name) => [name, process.env[name]]));
for (const name of NAMES) process.env[name] = `http://127.0.0.1:${String(proxy.port)}`;
for (const name of ELSE) Reflect.deleteProperty(process.env, name);
beforeEach(() => heard.splice(0));
afterAll(() => {
  for (const [name, value] of before)
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  proxy.stop(true);
  void server.stop(true);
  void beside.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

test("the user's proxy does work here, or the rest shows nothing", async () => {
  await fetch(address);
  expect(heard).toHaveLength(1);
});

test("what is asked of this computer goes to it, whatever proxy there is", async () => {
  const { status, bytes } = await askDirectly(address, { method: "POST", body: "a secret" });
  expect(status).toBe(200);
  expect(new TextDecoder().decode(bytes)).toContain("a secret");
  expect(heard).toEqual([]);
});

test("a conversation with Ollama stays here", async () => {
  const model = await createOllama(address).open("ollama:x", 4096);
  expect(await model.ask({ messages: [{ role: "user", content: "a secret" }] })).toContain(
    "a secret",
  );
  expect(heard).toEqual([]);
});

test("so does what is asked at a Unix socket, as Butler's own server is", async () => {
  const options: RequestInit & { unix: string } = { unix: socket };
  expect(await (await fetch("http://localhost/", options)).text()).toBe("beside");
  expect(heard).toEqual([]);
});

test("it is sent nowhere else, reads no more than it may, and can be ended", async () => {
  expect((await askDirectly(`${address}/on`)).ok).toBe(false);
  await expect(askDirectly(`${address}/long`, { most: 100 })).rejects.toThrow("longer");
  await expect(
    askDirectly(`${address}/never`, { signal: AbortSignal.timeout(50) }),
  ).rejects.toThrow();
  await expect(askDirectly("http://127.0.0.1:9/")).rejects.toThrow();
});
