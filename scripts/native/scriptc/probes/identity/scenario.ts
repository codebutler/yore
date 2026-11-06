import type { IdentityPersistence } from "../../../../../sdk/system/identity/internal/identity-persistence.ts";
import type { SqliteFileHost } from "../../../../../sdk/system/files/internal/backends/sqlite-host.ts";
import { createPortableIdentity } from "../../../portable-identity.ts";

function check(value: boolean, message: string): void {
  if (!value) throw new Error(message);
}
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function exerciseIdentity(
  host: SqliteFileHost,
  root: string,
  readOnly: boolean,
  owner: IdentityPersistence & { disposeAsync(): Promise<void> },
) {
  const peer = {
    pubkey: "ab".repeat(32),
    hostname: "native-probe",
    sharedPaths: ["/Shared"],
    sharingEnabled: true,
  };
  try {
    if (!readOnly) {
      check((await owner.getIdentity()) === null, "Fresh identity was not empty");
      const key = new Uint8Array(40).fill(7);
      const bytes = new Uint8Array([0, 255]);
      await owner.setIdentity({
        nostrPrivKey: key.subarray(4, 36),
        nostrPubkey: peer.pubkey,
        screenName: "Native probe",
        prefs: { nested: { bytes, absent: undefined, text: "雪\u0000" } },
      });
      await owner.writeNeighborIdentity(peer);
      key.fill(9);
      bytes.fill(9);
    }
    const identity = await owner.getIdentity();
    if (!identity) throw new Error("Missing identity");
    check(
      identity.nostrPrivKey.length === 32 &&
        identity.nostrPrivKey[0] === 7 &&
        identity.nostrPrivKey[31] === 7,
      "Identity bytes changed",
    );
    check(
      identity.nostrPubkey === peer.pubkey && identity.screenName === "Native probe",
      "Identity metadata changed",
    );
    const nested = identity.prefs?.nested;
    if (!record(nested)) throw new Error("Missing preferences");
    const bytes = nested.bytes;
    check(
      bytes instanceof Uint8Array && bytes[0] === 0 && bytes[1] === 255,
      "Preference bytes changed",
    );
    check(
      Object.hasOwn(nested, "absent") && nested.absent === undefined && nested.text === "雪\u0000",
      "Nested preferences changed",
    );
    identity.nostrPrivKey.fill(3);
    const again = await owner.getIdentity();
    check(again !== null && again.nostrPrivKey[0] === 7, "Identity reads share key bytes");
    const neighbors = await owner.readNeighborIdentity();
    check(
      neighbors !== null &&
        neighbors.hostname === peer.hostname &&
        neighbors.pubkey === peer.pubkey &&
        neighbors.sharedPaths.length === 1 &&
        neighbors.sharedPaths[0] === "/Shared" &&
        neighbors.sharingEnabled,
      "Neighbor identity changed",
    );
  } finally {
    await owner.disposeAsync();
  }

  // A legacy marker must stop construction before any identity can be replaced.
  const legacy = root + "/legacy.sqlite3";
  const db = host.open(legacy, { create: true });
  try {
    if (!readOnly) {
      db.exec(
        "CREATE TABLE records (key TEXT PRIMARY KEY, encoding TEXT NOT NULL, value BLOB NOT NULL)",
      );
      db.query("INSERT INTO records VALUES (?,?,?)").run(
        "identity",
        "bun-v8-serialize-v1",
        new Uint8Array([170, 0, 254]),
      );
    }
  } finally {
    db.close();
  }
  let refused = false;
  try {
    createPortableIdentity({ path: legacy, host }).dispose();
  } catch (error) {
    refused =
      error instanceof Error &&
      error.message.includes("Unsupported portable identity persistence encoding");
  }
  check(refused, "Legacy identity was not refused");
  const verify = host.open(legacy, { create: false });
  try {
    const row = verify.query("SELECT encoding,value FROM records WHERE key=?").get("identity");
    if (!row) throw new Error("Legacy identity disappeared");
    const value = row.value;
    check(
      row.encoding === "bun-v8-serialize-v1" &&
        value instanceof Uint8Array &&
        value.length === 3 &&
        value[0] === 170 &&
        value[1] === 0 &&
        value[2] === 254,
      "Legacy identity changed",
    );
  } finally {
    verify.close();
  }
  console.log(
    readOnly
      ? "identity reopen: keys, nested preferences, neighbors and legacy refusal preserved"
      : "identity write: byte views and independent records persisted without legacy overwrite",
  );
}
