import { expect, test } from "bun:test";

for (const failure of ["none", "open", "close", "both-close"]) {
  test(`browser identity disposal awaits both pending opens and preserves ${failure} failure`, async () => {
    const source = `
import { strict as assert } from "node:assert";
import { createBrowserIdentityPersistence } from ${JSON.stringify(import.meta.resolve("./browser-identity-persistence.ts"))};
const failure = ${JSON.stringify(failure)};
const requests = [];
globalThis.indexedDB = { open() { const request = {}; requests.push(request); return request; } };
const store = createBrowserIdentityPersistence();
const identity = store.getIdentity().catch(error => error);
const neighbor = store.readNeighborIdentity().catch(error => error);
assert.equal(requests.length, 2);
const disposal = store.dispose();
assert.equal(store.dispose(), disposal);
let settled = false;
const result = disposal.then(() => { settled = true; }, error => { settled = true; return error; });
await assert.rejects(store.getIdentity(), /disposed/);
assert.equal(requests.length, 2);
assert.equal(settled, false);
const firstError = new Error("first database failed");
const secondError = new Error("second database failed");
const closed = [];
requests[0].result = { close() {
  closed.push("identity");
  assert.equal(store.dispose(), disposal);
  if (failure === "close" || failure === "both-close") throw firstError;
} };
if (failure === "open") {
  requests[0].error = firstError;
  requests[0].onerror();
} else requests[0].onsuccess();
await Promise.resolve(); await Promise.resolve();
assert.equal(settled, false);
requests[1].result = { close() {
  closed.push("neighbor");
  if (failure === "both-close") throw secondError;
} };
requests[1].onsuccess();
const error = await result;
assert.deepEqual(closed, failure === "open" ? ["neighbor"] : ["identity", "neighbor"]);
if (failure === "none") assert.equal(error, undefined);
else if (failure === "both-close") {
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(error.errors, [firstError, secondError]);
} else assert.equal(error, firstError);
assert.equal(store.dispose(), disposal);
assert.deepEqual(closed, failure === "open" ? ["neighbor"] : ["identity", "neighbor"]);
const identityError = await identity;
if (failure === "open") assert.equal(identityError, firstError);
else assert.match(identityError.message, /disposed/);
assert.match((await neighbor).message, /disposed/);
`;
    const child = Bun.spawn([process.execPath, "--eval", source], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [status, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
  });
}
