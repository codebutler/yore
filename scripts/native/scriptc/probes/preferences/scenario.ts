import type { StorageHost } from "../../../../../sdk/platform/storage-host.ts";
import type {
  RecordStore,
  RecordTransaction,
} from "../../../../../sdk/platform/native/record-store-contract.ts";

type Owner = StorageHost & { dispose(): void };
function equal(actual: unknown, expected: unknown, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(message);
}
function rejects(operation: () => unknown, message: string): void {
  try {
    operation();
  } catch {
    return;
  }
  throw new Error(message);
}

/** Identical assertions for the original Bun host, extracted Bun host and
 * statically linked scriptc host. The runner supplies a real preexisting DB. */
export function exercisePreferences(
  create: () => Owner,
  openRecords: () => RecordStore<string>,
  readOnly: boolean,
): void {
  const owner = create();
  try {
    equal(owner.local.get("legacy"), "preserved", "existing profile row changed");
    if (readOnly) {
      equal(owner.local.get("persisted"), "雪\u0000🙂", "cross-process value changed");
      equal(owner.session.entries(), [], "session persisted across process restart");
      console.log("reopen: preserved UTF-8/NUL and empty session");
      return;
    }
    const changes: Array<string | null> = [];
    const stop = owner.onLocalChange((change) => {
      equal(change.origin, "local", "wrong change origin");
      changes.push(change.key);
    });
    owner.local.set("empty", "");
    owner.local.set("empty", "");
    owner.local.set("key\u0000suffix", "雪\u0000🙂");
    equal(owner.local.get("key\u0000suffix"), "雪\u0000🙂", "text boundary truncated");
    owner.local.set("prefix:a", "a");
    owner.local.set("prefix:b", "b");
    equal(
      owner.local.entries("prefix:"),
      [
        ["prefix:a", "a"],
        ["prefix:b", "b"],
      ],
      "prefix order",
    );
    owner.local.delete("missing");
    owner.local.delete("prefix:b");
    const beforeFailure = changes.length;
    rejects(() => {
      owner.local.set("refused", "new");
    }, "trigger failure was swallowed");
    equal(owner.local.get("refused"), "old", "failed update changed the row");
    equal(changes.length, beforeFailure, "failed write emitted a change");
    owner.session.set("temporary", "yes");
    equal(owner.session.get("temporary"), "yes", "session write");
    equal(
      changes,
      ["empty", "key\u0000suffix", "prefix:a", "prefix:b", "prefix:b"],
      "change semantics",
    );
    owner.local.clear();
    owner.local.clear();
    equal(changes.length, beforeFailure + 1, "clear must notify once");
    equal(changes[changes.length - 1], null, "clear key");
    owner.local.set("legacy", "preserved");
    owner.local.set("persisted", "雪\u0000🙂");
    stop();
    owner.dispose();
    owner.dispose();
    rejects(() => {
      owner.local.get("legacy");
    }, "disposed local store remained usable");
    rejects(() => {
      owner.session.get("temporary");
    }, "disposed session remained usable");
    rejects(() => {
      owner.onLocalChange(() => {});
    }, "disposed subscriptions remained usable");
  } finally {
    owner.dispose();
  }

  const records = openRecords();
  try {
    rejects(() => {
      records.transaction("readwrite", (tx) => {
        tx.put([], "legacy", "wrong");
        tx.put([], "rolled-back", "wrong");
        throw new Error("intentional rollback");
      });
    }, "transaction failure was swallowed");
    records.transaction("readonly", (tx) => {
      equal(tx.get([], "legacy"), "preserved", "rollback lost original value");
      equal(tx.get([], "rolled-back"), null, "rollback retained inserted row");
      rejects(() => {
        tx.put([], "readonly", "wrong");
      }, "readonly write allowed");
      rejects(() => {
        tx.get(["unexpected"], "legacy");
      }, "invalid scope allowed");
      rejects(() => {
        records.transaction("readonly", () => 0);
      }, "nested transaction allowed");
      rejects(() => {
        records.dispose();
      }, "active transaction disposed");
    });
    let escaped: RecordTransaction<string> | null = null;
    records.transaction("readonly", (tx) => {
      escaped = tx;
    });
    // Keep the use inside a closure: assignment occurs in the transaction.
    rejects(() => {
      if (escaped) escaped.get([], "legacy");
    }, "ended transaction remained usable");
    records.dispose();
    records.dispose();
    rejects(() => {
      records.transaction("readonly", () => 0);
    }, "closed connection remained usable");
  } finally {
    records.dispose();
  }
  console.log("preferences: persistence, text, notifications, rollback and ownership passed");
}
