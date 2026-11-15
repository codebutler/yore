import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  configurationSchema,
  messageSchema,
  messageSchemas,
} from "./native-sqlite-probe-protocol.mjs";

test("validates actual SQLite child's ready and binary-record evidence", async () => {
  const rootDirectory = await mkdtemp(join(tmpdir(), "yore-sqlite-protocol-"));
  try {
    const child = Bun.spawn(
      [
        process.execPath,
        new URL("./native-sqlite-user-fs-child.mjs", import.meta.url).pathname,
        JSON.stringify({ mode: "write-seed", rootDirectory }),
      ],
      { stdout: "pipe", stderr: "pipe" },
    );
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exit).toBe(0);
    expect(stderr).toBe("");
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(2);
    const ready = messageSchemas.ready.parse(JSON.parse(lines[0] ?? "null"));
    const closed = messageSchemas.closed.parse(JSON.parse(lines[1] ?? "null"));
    expect(ready.pid).toBe(child.pid);
    expect(closed.rootDirectory).toBe(rootDirectory);
    expect(closed.record.body).toBe("after");
    expect(closed.record.parts).toEqual([
      { type: "application/octet-stream", bytes: [1, 2] },
      { type: "application/octet-stream", bytes: [3] },
    ]);
    expect(closed.record.forks).toEqual({
      rsrc: { type: "application/x-mac-resource-fork", bytes: [4, 5] },
    });
  } finally {
    await rm(rootDirectory, { recursive: true, force: true });
  }
});

test("rejects malformed process identity and child configuration", () => {
  expect(() =>
    configurationSchema.parse({ mode: "write-seed", rootDirectory: "relative" }),
  ).toThrow();
  expect(() =>
    messageSchema.parse({ type: "ready", pid: "123", mode: "write-seed", rootDirectory: "/tmp" }),
  ).toThrow();
  expect(() =>
    messageSchemas.closed.parse({
      type: "closed",
      pid: 123,
      mode: "write-seed",
      rootDirectory: "/tmp",
      record: null,
      versions: [],
    }),
  ).toThrow();
});
