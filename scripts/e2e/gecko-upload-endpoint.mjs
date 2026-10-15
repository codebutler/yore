#!/usr/bin/env node
// Local multipart receiver for the Surf directory-input browser probe.
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";

const reportPath = process.argv[2];
if (!reportPath || !process.send) throw new Error("Expected report path and IPC channel");

const server = createServer(async (request, response) => {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (request.method === "OPTIONS") {
    response.writeHead(204).end();
    return;
  }
  if (request.method !== "POST" || request.url !== "/upload") {
    response.writeHead(404).end();
    return;
  }
  try {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const form = await new Request("http://localhost/upload", {
      method: "POST",
      headers: request.headers,
      body: Buffer.concat(chunks),
    }).formData();
    const files = await Promise.all(
      form.getAll("directory").map(async (file) => ({
        name: file.name,
        bytes: [...new Uint8Array(await file.arrayBuffer())],
      })),
    );
    writeFileSync(reportPath, JSON.stringify(files));
    response.writeHead(200, { "Content-Type": "application/json" }).end('{"ok":true}');
  } catch (error) {
    response.writeHead(500).end(String(error));
  }
});

server.listen(0, "127.0.0.1", () => process.send({ port: server.address().port }));
