#!/usr/bin/env bun
import assert from "node:assert/strict";

/** @import { FrameCommit } from "./calc-frame-queue.mjs" */
import { CalcFrameQueue } from "./calc-frame-queue.mjs";

let assertions = 0;
/** @template T @param {unknown} actual @param {T} expected @param {string} [message] @returns {asserts actual is T} */
function equal(actual, expected, message) {
  assertions++;
  if (message === undefined) assert.equal(actual, expected);
  else assert.equal(actual, expected, message);
}
/** @param {unknown} actual @param {unknown} expected @param {string} [message] */
function deepEqual(actual, expected, message) {
  assertions++;
  if (message === undefined) assert.deepEqual(actual, expected);
  else assert.deepEqual(actual, expected, message);
}
/** @param {unknown} value @param {string} [message] @returns {asserts value} */
function ok(value, message) {
  assertions++;
  if (message === undefined) assert.ok(value);
  else assert.ok(value, message);
}

/** @param {CalcFrameQueue} queue @param {boolean} accepted @param {FrameCommit[]} submissions */
function submit(queue, accepted, submissions) {
  const commit = queue.pendingCommit;
  ok(commit, "A submission requires a pending immutable snapshot");
  submissions.push(commit);
  if (accepted) queue.acceptPending(commit);
  return accepted;
}

const queue = new CalcFrameQueue();
/** @type {FrameCommit[]} */
const submissions = [];
queue.invalidate();
const renderA = queue.beginRender(1n);
ok(renderA);
const pixelsA = new Uint8Array([1, 2, 3, 4]);
const commitA = { generation: 1n, sequence: 1n, pixels: pixelsA };
queue.finishRender(renderA, commitA);
equal(queue.pendingCommit, commitA);
equal(queue.dirty, false);

// A is backpressured. A later invalidation must not mutate or replace its
// immutable bytes/sequence, and accepting A must not consume the newer work.
const rejectedA = queue.pendingCommit;
equal(submit(queue, false, submissions), false);
queue.invalidate();
equal(queue.pendingCommit, rejectedA);
equal(queue.pendingCommit.pixels, pixelsA);
deepEqual([...queue.pendingCommit.pixels], [1, 2, 3, 4]);
equal(queue.pendingCommit.sequence, 1n);
equal(queue.dirty, true);
equal(submit(queue, true, submissions), true);
equal(submissions.length, 2);
equal(submissions[0], rejectedA);
equal(submissions[1], rejectedA);
equal(submissions[0].pixels, submissions[1].pixels);
equal(queue.dirty, true);

const renderB = queue.beginRender(1n);
ok(renderB);
const commitB = { generation: 1n, sequence: 2n, pixels: new Uint8Array([9, 8, 7, 6]) };
queue.finishRender(renderB, commitB);
equal(queue.pendingCommit, commitB);
equal(submit(queue, true, submissions), true);
equal(submissions.filter((commit) => commit === commitB).length, 1);
equal(queue.idle, true);
equal(queue.beginRender(1n), null, "B must render and submit exactly once");

// Invalidation during flush/draw is newer than the render-start ticket.
queue.invalidate();
const renderC = queue.beginRender(1n);
ok(renderC);
queue.invalidate();
queue.finishRender(renderC, {
  generation: 1n,
  sequence: 3n,
  pixels: new Uint8Array([5]),
});
const commitC = queue.pendingCommit;
queue.acceptPending(commitC);
equal(queue.dirty, true);
const renderD = queue.beginRender(1n);
ok(renderD);
queue.cancelRender(renderD);
equal(queue.dirty, true);

// A resize discards an unaccepted old-generation snapshot. Coalesced old and
// resize invalidations produce one render for the new generation, never an A
// retry against a retired mapping.
const resizeQueue = new CalcFrameQueue();
/** @type {FrameCommit[]} */
const resizeSubmissions = [];
resizeQueue.invalidate();
const oldRender = resizeQueue.beginRender(1n);
ok(oldRender);
const oldCommit = { generation: 1n, sequence: 1n, pixels: new Uint8Array([4, 3, 2, 1]) };
resizeQueue.finishRender(oldRender, oldCommit);
resizeQueue.invalidate();
equal(resizeQueue.discardPendingGeneration(1n), oldCommit);
resizeQueue.invalidate();
const resizedRender = resizeQueue.beginRender(2n);
ok(resizedRender);
equal(resizedRender.generation, 2n);
const resizedCommit = { generation: 2n, sequence: 1n, pixels: new Uint8Array([6]) };
resizeQueue.finishRender(resizedRender, resizedCommit);
equal(submit(resizeQueue, true, resizeSubmissions), true);
deepEqual(
  resizeSubmissions.map((commit) => commit.generation),
  [2n],
  "resize must never retry the discarded generation-1 snapshot",
);
equal(resizeQueue.idle, true);
equal(resizeQueue.beginRender(2n), null, "resize work must coalesce into one render");

console.log(
  JSON.stringify({
    schema: 1,
    classification: "calc-frame-queue-pass",
    assertions,
    coverage: [
      "immutable-backpressured-snapshot-retry",
      "newer-invalidation-survives-acceptance",
      "invalidation-during-render-survives",
      "exactly-one-followup-render",
      "resize-discards-retired-generation-pending-snapshot",
      "resize-invalidations-coalesce",
    ],
  }),
);
