#!/usr/bin/env bun

import assert from "node:assert/strict";
import { z } from "zod";
import {
  configurationSchema,
  messageSchema,
  messageSchemas,
  recordSchema,
} from "./native-sqlite-probe-protocol.mjs";
/** @typedef {z.infer<typeof messageSchema>} Message */
/** @typedef {z.infer<typeof recordSchema>} RecordEvidence */
/** @typedef {{name:string,configuration:z.infer<typeof configurationSchema>,processHandle:Bun.Subprocess<"pipe","pipe","pipe">,pid:number,deadline:number,messages:Message[],lines:AsyncGenerator<Message>,stderrPromise:Promise<string>,exited:boolean}} Session */
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const childPath = resolve(repository, "scripts/native/native-sqlite-user-fs-child.mjs");
const backendPath = resolve(
  repository,
  "sdk",
  "system",
  "files",
  "internal",
  "backends",
  "native-sqlite-user-fs.ts",
);
const bunPath = "/opt/homebrew/bin/bun";
const scenarioLifetimeMilliseconds = 10_000;
/** @type {Set<Session>} */
const activeSessions = new Set();

function parseOutputArgument() {
  const index = process.argv.indexOf("--output");
  if (index < 0) return null;
  const value = process.argv[index + 1];
  assert.ok(value && value.startsWith("/"), "--output requires an absolute path");
  assert.equal(index + 2, process.argv.length, "Unexpected arguments after --output");
  return value;
}

function createOutputDirectory() {
  const requested = parseOutputArgument();
  if (!requested) return mkdtempSync("/private/tmp/yore-native-sqlite-durability-");
  assert.equal(existsSync(requested), false, `Refusing to reuse output directory: ${requested}`);
  mkdirSync(requested);
  return requested;
}

/** @param {string} path */
function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** @template T
 * @param {{name:string,deadline:number}} session
 * @param {T | PromiseLike<T>} promise
 * @param {string} stage
 * @returns {Promise<T>} */
function withDeadline(session, promise, stage) {
  const remaining = session.deadline - performance.now();
  if (remaining <= 0) return Promise.reject(new Error(`${session.name}: deadline at ${stage}`));
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {Promise<never>} */
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${session.name}: deadline at ${stage}`));
    }, remaining);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/** @param {ReadableStream<Uint8Array>} stream */
async function* jsonLines(stream) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      for (;;) {
        const newline = buffered.indexOf("\n");
        if (newline < 0) break;
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (line) yield messageSchema.parse(JSON.parse(line));
      }
    }
    buffered += decoder.decode();
    if (buffered) yield messageSchema.parse(JSON.parse(buffered));
  } finally {
    reader.releaseLock();
  }
}

/** @param {string} name
 * @param {z.infer<typeof configurationSchema>} configuration
 * @returns {Session} */
function spawnChild(name, configuration) {
  configuration = configurationSchema.parse(configuration);
  const processHandle = Bun.spawn([bunPath, childPath, JSON.stringify(configuration)], {
    cwd: repository,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env },
  });
  /** @type {Session} */
  const session = {
    name,
    configuration,
    processHandle,
    pid: processHandle.pid,
    deadline: performance.now() + scenarioLifetimeMilliseconds,
    messages: [],
    lines: jsonLines(processHandle.stdout)[Symbol.asyncIterator](),
    stderrPromise: new Response(processHandle.stderr).text(),
    exited: false,
  };
  activeSessions.add(session);
  return session;
}

/** @param {Session} session
 * @param {string} stage */
async function nextMessage(session, stage) {
  const next = await withDeadline(session, session.lines.next(), stage);
  assert.ok(!next.done, `${session.name}: stdout EOF at ${stage}`);
  const message = next.value;
  assert.equal(message.pid, session.pid, `${session.name}: child-reported PID mismatch`);
  assert.equal(message.mode, session.configuration.mode, `${session.name}: mode mismatch`);
  assert.equal(
    message.rootDirectory,
    session.configuration.rootDirectory,
    `${session.name}: root mismatch`,
  );
  session.messages.push(message);
  if (message.type === "fatal")
    throw new Error(`${session.name}: ${z.string().parse(message.error)}`);
  return message;
}

/** @param {Session} session */
async function awaitReady(session) {
  const ready = await nextMessage(session, "READY");
  assert.equal(ready.type, "ready", `${session.name}: first message was not READY`);
  return ready;
}

/** @param {Session} session
 * @param {number} expectedExitCode */
async function finishSession(session, expectedExitCode) {
  const exitCode = await withDeadline(session, session.processHandle.exited, "child exit");
  session.exited = true;
  assert.equal(exitCode, expectedExitCode, `${session.name}: unexpected exit code`);
  const eof = await withDeadline(session, session.lines.next(), "stdout EOF");
  assert.equal(eof.done, true, `${session.name}: unexpected trailing stdout message`);
  const stderr = await withDeadline(session, session.stderrPromise, "stderr EOF");
  if (expectedExitCode === 0) assert.equal(stderr, "", `${session.name}: unexpected stderr`);
  activeSessions.delete(session);
  return { exitCode, stderr };
}

/** @template {{type:string}} T
 * @param {string} name
 * @param {z.infer<typeof configurationSchema>} configuration
 * @param {string} expectedType
 * @param {z.ZodType<T>} schema */
async function runClosedChild(name, configuration, expectedType, schema) {
  const session = spawnChild(name, configuration);
  await awaitReady(session);
  const result = schema.parse(await nextMessage(session, expectedType));
  assert.equal(result.type, expectedType, `${name}: unexpected result type`);
  const completion = await finishSession(session, 0);
  return { pid: session.pid, messages: session.messages, result, completion };
}

/** @template {{type:string}} T
 * @param {string} name
 * @param {z.infer<typeof configurationSchema>} configuration
 * @param {string} armedType
 * @param {z.ZodType<T>} schema */
async function runKilledChild(name, configuration, armedType, schema) {
  const session = spawnChild(name, configuration);
  await awaitReady(session);
  const armed = schema.parse(await nextMessage(session, armedType));
  assert.equal(armed.type, armedType, `${name}: unexpected armed type`);
  // The direct process handle is the ownership authority. No reported PID is
  // signaled until READY and the armed message both match that handle's PID.
  session.processHandle.kill("SIGKILL");
  const exitCode = await withDeadline(session, session.processHandle.exited, "killed child exit");
  session.exited = true;
  assert.notEqual(exitCode, 0, `${name}: killed child reported successful exit`);
  const eof = await withDeadline(session, session.lines.next(), "killed stdout EOF");
  assert.equal(eof.done, true, `${name}: unexpected trailing stdout after kill`);
  const stderr = await withDeadline(session, session.stderrPromise, "killed stderr EOF");
  activeSessions.delete(session);
  return { pid: session.pid, messages: session.messages, armed, exitCode, stderr };
}

/** @param {{integrityCheck:unknown[],foreignKeyCheck:unknown[]}} checks
 * @param {string} label */
function assertDatabaseChecks(checks, label) {
  assert.deepEqual(checks.integrityCheck, [{ integrity_check: "ok" }], `${label}: integrity_check`);
  assert.deepEqual(checks.foreignKeyCheck, [], `${label}: foreign_key_check`);
}

/** @param {RecordEvidence | null} record
 * @param {RecordEvidence} expected */
function assertBinaryRecord(record, expected) {
  assert.ok(record, "Expected a binary file record");
  record = recordSchema.parse(record);
  assert.equal(record.id, expected.id);
  assert.equal(record.path, expected.path);
  assert.equal(record.body, expected.body);
  assert.equal(record.type, expected.type);
  assert.equal(record.mime, expected.mime);
  assert.deepEqual(record.parts, expected.parts);
  assert.deepEqual(record.forks, expected.forks);
}

/** @param {string} outputDirectory
 * @param {string} rootDirectory
 * @param {string} label */
function snapshotCrashFiles(outputDirectory, rootDirectory, label) {
  const snapshotDirectory = resolve(outputDirectory, "crash-snapshots");
  if (!existsSync(snapshotDirectory)) mkdirSync(snapshotDirectory);
  const database = resolve(rootDirectory, "yore-user-fs.sqlite3");
  const copied = [];
  for (const suffix of ["", "-wal", "-shm"]) {
    const source = `${database}${suffix}`;
    if (!existsSync(source)) continue;
    const destination = resolve(snapshotDirectory, `${label}.sqlite3${suffix}`);
    copyFileSync(source, destination);
    copied.push({
      source,
      destination,
      bytes: statSync(destination).size,
      sha256: sha256(destination),
    });
  }
  assert.ok(
    copied.some(({ source }) => source === database),
    `${label}: database snapshot missing`,
  );
  return copied;
}

/** @param {string} rootDirectory
 * @param {ReadonlySet<string>} excludedPaths */
function inventoryFiles(rootDirectory, excludedPaths) {
  /** @type {Array<{path:string,bytes:number,sha256:string}>} */
  const files = [];
  /** @param {string} directory */
  const visit = (directory) => {
    for (const name of readdirSync(directory)) {
      const path = resolve(directory, name);
      const stat = statSync(path);
      if (stat.isDirectory()) visit(path);
      else if (!excludedPaths.has(path))
        files.push({ path, bytes: stat.size, sha256: sha256(path) });
    }
  };
  visit(rootDirectory);
  return files.sort((left, right) => left.path.localeCompare(right.path));
}

async function cleanupOwnedSessions() {
  const reports = [];
  for (const session of activeSessions) {
    try {
      session.deadline = performance.now() + 3_000;
      if (!session.exited) session.processHandle.kill("SIGKILL");
      const exitCode = await withDeadline(session, session.processHandle.exited, "cleanup exit");
      session.exited = true;
      reports.push({ name: session.name, pid: session.pid, exitCode });
    } catch (error) {
      reports.push({
        name: session.name,
        pid: session.pid,
        error: String(error instanceof Error ? error.stack || error : error),
      });
    }
  }
  activeSessions.clear();
  return reports;
}

const outputDirectory = createOutputDirectory();
const evidencePath = resolve(outputDirectory, "probe.json");
const eventLogPath = resolve(outputDirectory, "events.jsonl");
const roots = Object.fromEntries(
  ["write-reopen", "committed-kill", "uncommitted-kill", "isolated-left", "isolated-right"].map(
    (name) => {
      const path = resolve(outputDirectory, name);
      mkdirSync(path);
      return [name, path];
    },
  ),
);
/** @type {{schema:number,classification:string,status:string,outputDirectory:string,evidencePath:string,runtime:object,sources:object,roots:Record<string,string>,events:object[],scenarios:Record<string,unknown>,cleanup?:unknown,files?:ReturnType<typeof inventoryFiles>,error?:string}} */
const evidence = {
  schema: 1,
  classification: "native-sqlite-user-fs-fresh-process-and-kill-durability",
  status: "running",
  outputDirectory,
  evidencePath,
  runtime: { bunPath, bunVersion: Bun.version },
  sources: {
    backend: { path: backendPath, sha256: sha256(backendPath) },
    child: { path: childPath, sha256: sha256(childPath) },
    probe: { path: fileURLToPath(import.meta.url), sha256: sha256(fileURLToPath(import.meta.url)) },
  },
  roots,
  events: [],
  scenarios: {},
};

/** @param {string} stage
 * @param {Record<string,unknown>} [details] */
function persist(stage, details = {}) {
  const event = { sequence: evidence.events.length + 1, stage, ...details };
  evidence.events.push(event);
  appendFileSync(eventLogPath, `${JSON.stringify(event)}\n`);
  writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
}

try {
  persist("probe-started", { parentPid: process.pid });

  const write = await runClosedChild(
    "A-write-close",
    { mode: "write-seed", rootDirectory: roots["write-reopen"] },
    "closed",
    messageSchemas.closed,
  );
  const expectedBinary = {
    id: write.result.record.id,
    path: "/Documents/native.bin",
    body: "after",
    type: "file",
    mime: "application/octet-stream",
    parts: [
      { type: "application/octet-stream", bytes: [1, 2] },
      { type: "application/octet-stream", bytes: [3] },
    ],
    forks: { rsrc: { type: "application/x-mac-resource-fork", bytes: [4, 5] } },
  };
  assertBinaryRecord(write.result.record, expectedBinary);
  assert.equal(write.result.versions.length, 1);
  const versionId = write.result.versions[0].vid;
  persist("A-write-close", { pid: write.pid, id: expectedBinary.id, versionId });

  const reopen = await runClosedChild(
    "B-reopen-restore",
    {
      mode: "reopen-restore",
      rootDirectory: roots["write-reopen"],
      versionId,
    },
    "reopened-restored",
    messageSchemas.reopened,
  );
  assertBinaryRecord(reopen.result.beforeRestore, expectedBinary);
  assert.ok(reopen.result.prior, "Saved prior version is absent");
  assert.equal(reopen.result.prior.vid, versionId);
  assertBinaryRecord(reopen.result.prior.snapshot, { ...expectedBinary, body: "before" });
  assertBinaryRecord(reopen.result.restored, { ...expectedBinary, body: "before" });
  assert.deepEqual(reopen.result.versionsBefore, write.result.versions);
  assert.equal(reopen.result.versionsAfter.length, 2);
  assertDatabaseChecks(reopen.result.checks, "write/reopen");
  evidence.scenarios.writeReopen = { write, reopen };
  persist("B-reopen-restore", { pid: reopen.pid, id: expectedBinary.id, versionId });

  const committed = await runKilledChild(
    "committed-kill",
    { mode: "commit-hold", rootDirectory: roots["committed-kill"] },
    "committed",
    messageSchemas.committed,
  );
  const committedSnapshots = snapshotCrashFiles(
    outputDirectory,
    roots["committed-kill"],
    "committed-kill-before-reopen",
  );
  const committedVerify = await runClosedChild(
    "committed-recovery",
    {
      mode: "verify-record",
      rootDirectory: roots["committed-kill"],
      path: "/committed.bin",
    },
    "verified",
    messageSchemas.verified,
  );
  assertBinaryRecord(committedVerify.result.record, {
    id: committed.armed.record.id,
    path: "/committed.bin",
    body: "committed-body",
    type: "file",
    mime: null,
    parts: [
      { type: "", bytes: [21, 22] },
      { type: "", bytes: [23] },
    ],
    forks: { rsrc: { type: "application/x-fork", bytes: [24] } },
  });
  assertDatabaseChecks(committedVerify.result.checks, "committed recovery");
  evidence.scenarios.committedKill = { committed, snapshots: committedSnapshots, committedVerify };
  persist("committed-kill-recovered", { killedPid: committed.pid });

  const uncommitted = await runKilledChild(
    "uncommitted-kill",
    { mode: "uncommitted-hold", rootDirectory: roots["uncommitted-kill"] },
    "armed-uncommitted",
    messageSchemas.armed,
  );
  const uncommittedSnapshots = snapshotCrashFiles(
    outputDirectory,
    roots["uncommitted-kill"],
    "uncommitted-kill-before-reopen",
  );
  const uncommittedVerify = await runClosedChild(
    "uncommitted-recovery",
    {
      mode: "verify-record",
      rootDirectory: roots["uncommitted-kill"],
      path: "/uncommitted",
    },
    "verified",
    messageSchemas.verified,
  );
  assert.equal(uncommittedVerify.result.record, null, "uncommitted record survived SIGKILL");
  assertDatabaseChecks(uncommittedVerify.result.checks, "uncommitted recovery");
  evidence.scenarios.uncommittedKill = {
    uncommitted,
    snapshots: uncommittedSnapshots,
    uncommittedVerify,
  };
  persist("uncommitted-kill-rolled-back", { killedPid: uncommitted.pid });

  const [leftWrite, rightWrite] = await Promise.all([
    runClosedChild(
      "isolated-left-write",
      { mode: "write-isolated", rootDirectory: roots["isolated-left"], body: "left" },
      "isolated-written",
      messageSchemas.isolated,
    ),
    runClosedChild(
      "isolated-right-write",
      { mode: "write-isolated", rootDirectory: roots["isolated-right"], body: "right" },
      "isolated-written",
      messageSchemas.isolated,
    ),
  ]);
  assert.notEqual(leftWrite.result.record.id, rightWrite.result.record.id);
  assertDatabaseChecks(leftWrite.result.checks, "isolated left write");
  assertDatabaseChecks(rightWrite.result.checks, "isolated right write");
  const [leftVerify, rightVerify] = await Promise.all([
    runClosedChild(
      "isolated-left-reopen",
      {
        mode: "verify-record",
        rootDirectory: roots["isolated-left"],
        path: "/shared-name",
      },
      "verified",
      messageSchemas.verified,
    ),
    runClosedChild(
      "isolated-right-reopen",
      {
        mode: "verify-record",
        rootDirectory: roots["isolated-right"],
        path: "/shared-name",
      },
      "verified",
      messageSchemas.verified,
    ),
  ]);
  assert.ok(leftVerify.result.record, "Isolated left record is absent");
  assert.ok(rightVerify.result.record, "Isolated right record is absent");
  assert.equal(leftVerify.result.record.id, leftWrite.result.record.id);
  assert.equal(leftVerify.result.record.body, "left");
  assert.equal(rightVerify.result.record.id, rightWrite.result.record.id);
  assert.equal(rightVerify.result.record.body, "right");
  assertDatabaseChecks(leftVerify.result.checks, "isolated left reopen");
  assertDatabaseChecks(rightVerify.result.checks, "isolated right reopen");
  evidence.scenarios.isolatedRoots = { leftWrite, rightWrite, leftVerify, rightVerify };
  persist("isolated-roots-verified", {
    leftId: leftWrite.result.record.id,
    rightId: rightWrite.result.record.id,
  });

  evidence.status = "pass";
  evidence.cleanup = await cleanupOwnedSessions();
  evidence.files = inventoryFiles(outputDirectory, new Set([evidencePath, eventLogPath]));
  persist("probe-passed", { files: evidence.files.length });
  console.log(
    JSON.stringify({
      pass: true,
      outputDirectory,
      evidencePath,
      scenarios: Object.keys(evidence.scenarios),
      files: evidence.files.length,
    }),
  );
} catch (error) {
  evidence.status = "fail";
  evidence.error = String(error instanceof Error ? error.stack || error : error);
  evidence.cleanup = await cleanupOwnedSessions();
  evidence.files = inventoryFiles(outputDirectory, new Set([evidencePath, eventLogPath]));
  persist("probe-failed", { error: evidence.error });
  console.error(evidence.error);
  process.exitCode = 1;
}
