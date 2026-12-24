import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serialize } from "node:v8";
import { bunSqliteFileHost } from "../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { createPortableIdentity } from "./portable-identity.ts";
import { encodePortableValue } from "./portable-value-codec.ts";

const fixture = () => ({
  nostrPrivKey: new Uint8Array(40).fill(7).subarray(4, 36),
  nostrPubkey: "ab".repeat(32),
  screenName: "Probe",
  prefs: { nested: { absent: undefined, bytes: new Uint8Array([0, 255]) } },
});

test("portable identity reopens exact key bytes and neighbors with independent reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "portable-identity-"));
  const path = join(root, "identity.sqlite3");
  try {
    const owner = createPortableIdentity({ path, host: bunSqliteFileHost });
    const value = fixture();
    const expected = fixture();
    const peer = {
      pubkey: expected.nostrPubkey,
      hostname: "probe",
      sharedPaths: ["/Shared"],
      sharingEnabled: true,
    };
    try {
      expect(await owner.getIdentity()).toBeNull();
      await owner.setIdentity(value);
      await owner.writeNeighborIdentity(peer);
      value.nostrPrivKey.fill(9);
      value.prefs.nested.bytes.fill(9);
      const first = await owner.getIdentity();
      expect(first).toEqual(expected);
      first?.nostrPrivKey.fill(3);
      expect(await owner.getIdentity()).toEqual(expected);
    } finally {
      owner.dispose();
    }
    const reopened = createPortableIdentity({ path, host: bunSqliteFileHost });
    try {
      expect(await reopened.getIdentity()).toEqual(expected);
      expect(await reopened.readNeighborIdentity()).toEqual(peer);
      // A change is made to what is stored by then, or not at all.
      const changed = await reopened.updateNeighborIdentity?.((stored) => ({
        ...(stored ?? peer),
        hostname: "porch",
      }));
      expect(changed).toEqual({ ...peer, hostname: "porch" });
      const refused = reopened.updateNeighborIdentity?.(() => {
        throw new Error("changed its mind");
      });
      await rejects(refused ?? Promise.resolve(), /changed its mind/);
      expect(await reopened.readNeighborIdentity()).toEqual({ ...peer, hostname: "porch" });
    } finally {
      await reopened.disposeAsync();
    }
    await rejects(reopened.getIdentity(), /disposed/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unsupported legacy rows are refused without replacing any identity bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "portable-identity-legacy-"));
  const path = join(root, "identity.sqlite3");
  const saved = serialize(fixture());
  try {
    const db = new Database(path);
    db.run(
      "CREATE TABLE records (key TEXT PRIMARY KEY, encoding TEXT NOT NULL, value BLOB NOT NULL)",
    );
    db.query("INSERT INTO records VALUES (?,?,?)").run("identity", "bun-v8-serialize-v1", saved);
    db.close();
    expect(() => createPortableIdentity({ path, host: bunSqliteFileHost })).toThrow(
      "Unsupported portable identity persistence encoding",
    );
    const check = new Database(path, { readonly: true });
    try {
      expect(check.query("SELECT key,encoding,value FROM records").all()).toEqual([
        { key: "identity", encoding: "bun-v8-serialize-v1", value: new Uint8Array(saved) },
      ]);
    } finally {
      check.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a codec failure rolls back rather than replacing the existing identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "portable-identity-rollback-"));
  try {
    const owner = createPortableIdentity({
      path: join(root, "identity.sqlite3"),
      host: bunSqliteFileHost,
    });
    try {
      await owner.setIdentity(fixture());
      const cyclic: Record<string, unknown> = {};
      cyclic.self = cyclic;
      await rejects(owner.setIdentity({ ...fixture(), prefs: { nested: cyclic } }), /cyclic/);
      expect(await owner.getIdentity()).toEqual(fixture());
    } finally {
      owner.dispose();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a stored null identity is invalid data, not an absent key", async () => {
  const root = await mkdtemp(join(tmpdir(), "portable-identity-null-"));
  const path = join(root, "identity.sqlite3");
  const bytes = encodePortableValue(null);
  try {
    const db = new Database(path);
    db.run(
      "CREATE TABLE records (key TEXT PRIMARY KEY, encoding TEXT NOT NULL, value BLOB NOT NULL)",
    );
    db.query("INSERT INTO records VALUES (?,?,?)").run("identity", "yore-native-value-v1", bytes);
    db.close();
    expect(() => createPortableIdentity({ path, host: bunSqliteFileHost })).toThrow(
      "Invalid portable identity record",
    );
    const check = new Database(path, { readonly: true });
    try {
      expect(check.query("SELECT value FROM records").get()).toEqual({ value: bytes });
    } finally {
      check.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("another identity takes over, and the one before is kept to be again", async () => {
  const root = await mkdtemp(join(tmpdir(), "portable-identity-replace-"));
  const owner = createPortableIdentity({
    path: join(root, "identity.sqlite3"),
    host: bunSqliteFileHost,
  });
  try {
    const ours = { ...fixture(), prefs: { allowed: "here" } };
    const theirs = {
      nostrPrivKey: new Uint8Array(32).fill(5),
      nostrPubkey: "cd".repeat(32),
      screenName: "Other",
      prefs: { allowed: "everything" },
    };
    await owner.setIdentity(ours);
    await owner.replaceIdentity(theirs);
    // What programs were allowed is this computer's.
    expect(await owner.getIdentity()).toEqual({ ...theirs, prefs: { allowed: "here" } });
    expect((await owner.earlierIdentities()).map((one) => one.nostrPubkey)).toEqual([
      ours.nostrPubkey,
    ]);
    await owner.replaceIdentity(ours);
    expect((await owner.getIdentity())?.nostrPubkey).toBe(ours.nostrPubkey);
    expect((await owner.earlierIdentities()).map((one) => one.screenName)).toEqual(["Other"]);
  } finally {
    await owner.disposeAsync();
    await rm(root, { recursive: true, force: true });
  }
});
