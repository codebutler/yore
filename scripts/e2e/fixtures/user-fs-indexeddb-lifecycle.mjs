import { ROOT_ID, createIndexedDbUserFsStorage } from "/sdk/system/files/internal/user-fs.ts";

function check(condition, message) {
  if (!condition) throw new Error(`userFS IndexedDB lifecycle: ${message}`);
}

function openDatabase(name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = () => upgrade?.(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error(`open ${name} failed`));
  });
}

function deleteDatabase(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error || new Error(`delete ${name} failed`));
    request.onblocked = () => reject(new Error(`delete ${name} remained blocked`));
  });
}

async function captureRejection(operation) {
  const missing = Symbol("missing rejection");
  let reason = missing;
  try {
    await operation;
  } catch (error) {
    reason = error;
  }
  check(reason !== missing, "operation unexpectedly fulfilled");
  return reason;
}

/**
 * Real-browser IndexedDB regression contract. This is intentionally callable
 * through the repository-pinned agent-browser rather than emulating IDB in
 * Bun.
 */
export async function runUserFsIndexedDbLifecycleContract() {
  const suffix = `${Date.now()}-${crypto.randomUUID()}`;
  const names = {
    falsey: `yore-user-fs-falsey-${suffix}`,
    drain: `yore-user-fs-drain-${suffix}`,
    queued: `yore-user-fs-queued-${suffix}`,
    blocked: `yore-user-fs-blocked-${suffix}`,
  };
  const ownedStorages = new Set();
  const blockers = new Set();
  const checks = [];
  const pass = (name) => checks.push(name);

  try {
    const falseyStorage = createIndexedDbUserFsStorage({ databaseName: names.falsey });
    ownedStorages.add(falseyStorage);
    await falseyStorage.ready();
    for (const [label, thrown] of [
      ["undefined", undefined],
      ["null", null],
      ["zero", 0],
    ]) {
      const id = `rollback-${label}`;
      const reason = await captureRejection(
        falseyStorage.write(async (transaction) => {
          await transaction.putRecord({
            id,
            parentId: ROOT_ID,
            name: id,
            type: "file",
            modifiedAt: 1,
          });
          throw thrown;
        }),
      );
      check(Object.is(reason, thrown), `${label} rejection identity was not preserved`);
      check(
        (await falseyStorage.read((transaction) => transaction.getRecord(id))) === null,
        `${label} rejection did not roll back`,
      );
    }
    pass("falsey rejection identity and rollback");
    await falseyStorage.dispose();
    ownedStorages.delete(falseyStorage);

    const drainStorage = createIndexedDbUserFsStorage({ databaseName: names.drain });
    ownedStorages.add(drainStorage);
    await drainStorage.ready();
    let transactionStarted;
    const started = new Promise((resolve) => {
      transactionStarted = resolve;
    });
    const transaction = drainStorage.write(async (writer) => {
      transactionStarted();
      for (let index = 0; index < 64; index++) {
        await writer.putRecord({
          id: `drain-${index}`,
          parentId: ROOT_ID,
          name: `drain-${index}`,
          type: "file",
          modifiedAt: index,
        });
      }
      return "committed";
    });
    await started;
    let disposalFinished = false;
    const firstDispose = drainStorage.dispose();
    const secondDispose = drainStorage.dispose();
    check(firstDispose === secondDispose, "dispose did not return its stable completion promise");
    void firstDispose.then(() => {
      disposalFinished = true;
    });
    await Promise.resolve();
    check(!disposalFinished, "dispose completed while an owned transaction was active");
    check((await transaction) === "committed", "active transaction did not finish normally");
    await firstDispose;
    check(disposalFinished, "dispose did not finish after transaction completion");
    ownedStorages.delete(drainStorage);
    pass("dispose drains active transaction");

    const queuedStorage = createIndexedDbUserFsStorage({ databaseName: names.queued });
    ownedStorages.add(queuedStorage);
    await queuedStorage.ready();
    let queuedOperationEntered = false;
    const queuedWrite = queuedStorage.write(async () => {
      queuedOperationEntered = true;
      return undefined;
    });
    const queuedDispose = queuedStorage.dispose();
    const queuedReason = await captureRejection(queuedWrite);
    check(
      queuedReason instanceof Error && queuedReason.message.includes("disposed"),
      "queued operation did not receive disposal error",
    );
    check(!queuedOperationEntered, "queued operation created a transaction after disposal");
    await queuedDispose;
    ownedStorages.delete(queuedStorage);
    pass("queued operation cannot cross disposal");

    const blocker = await openDatabase(names.blocked, 1, (database) => {
      database.createObjectStore("blocker");
    });
    blockers.add(blocker);
    const blockedStorage = createIndexedDbUserFsStorage({ databaseName: names.blocked });
    ownedStorages.add(blockedStorage);
    const blockedReason = await captureRejection(blockedStorage.ready());
    check(
      blockedReason instanceof Error && blockedReason.message === "IDB open blocked",
      "blocked open did not reject with its exact classification",
    );
    const blockedDispose = blockedStorage.dispose();
    check(blockedDispose === blockedStorage.dispose(), "blocked disposal promise was not stable");
    let blockedDisposalFinished = false;
    void blockedDispose.then(() => {
      blockedDisposalFinished = true;
    });
    await Promise.resolve();
    check(
      blockedDisposalFinished === false,
      "blocked request ownership ended before terminal event",
    );
    blocker.close();
    blockers.delete(blocker);
    await blockedDispose;
    ownedStorages.delete(blockedStorage);
    // Deletion would be blocked if the rejected open's late success leaked its
    // database connection.
    await deleteDatabase(names.blocked);
    delete names.blocked;
    pass("blocked open late success is closed");

    return { pass: true, checks };
  } finally {
    for (const blocker of blockers) blocker.close();
    await Promise.allSettled([...ownedStorages].map((storage) => storage.dispose()));
    await Promise.allSettled(Object.values(names).map((name) => deleteDatabase(name)));
  }
}
