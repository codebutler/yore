// One "app" of shared-store.test.ts's two-process race: at the agreed
// moment it opens the shared store on a (possibly empty) root, creates the
// identity the way the desktop's loadOrCreate does (read; none → make one,
// store it, read back what was stored) and writes 200 settings of its own.
// It prints the identity it ended up holding and every error it met.
import { randomBytes } from "node:crypto";
import { bunSqliteFileHost } from "../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { openSharedYoreStore } from "../shared-store.ts";

declare const Bun: { sleep(ms: number): Promise<void> };

const [root, id, startAt] = process.argv.slice(2);
if (!root || !id || !startAt) throw new Error("usage: shared-store-writer <root> <id> <startAt>");
const errors = [];
const elapsedMs: Record<string, number> = {};
let operation = "";
let started = 0;
function begin(label: string) {
  operation = label;
  started = performance.now();
}
function elapsed() {
  return Math.round((performance.now() - started) * 100) / 100;
}
function failure(error: unknown) {
  return {
    operation,
    elapsedMs: elapsed(),
    message: String(error),
    code: error instanceof Error && "code" in error ? error.code : null,
    errno: error instanceof Error && "errno" in error ? error.errno : null,
    stack: error instanceof Error ? error.stack : null,
  };
}

while (Date.now() < Number(startAt)) await Bun.sleep(1);
const startLagMs = Date.now() - Number(startAt);
let store: ReturnType<typeof openSharedYoreStore> | undefined;
let pubkey = "";
let written = 0;
let longestWriteMs = 0;
try {
  begin("openSharedYoreStore");
  store = openSharedYoreStore(root, bunSqliteFileHost);
  elapsedMs[operation] = elapsed();
  begin("identity.getIdentity");
  let record = await store.identity.getIdentity();
  elapsedMs[operation] = elapsed();
  if (!record) {
    const key = new Uint8Array(randomBytes(32));
    begin("identity.setIdentity");
    await store.identity.setIdentity({
      nostrPrivKey: key,
      nostrPubkey: Buffer.from(randomBytes(32)).toString("hex"),
      screenName: null,
    });
    elapsedMs[operation] = elapsed();
    begin("identity.readBack");
    record = await store.identity.getIdentity();
    elapsedMs[operation] = elapsed();
  }
  pubkey = record?.nostrPubkey ?? "";
  const writesStarted = performance.now();
  for (let n = 0; n < 200; n++) {
    const key = `yore.race.${id}.${String(n)}`;
    begin(`preferences.local.set(${key})`);
    try {
      store.preferences.local.set(key, String(n));
      written++;
    } catch (error) {
      errors.push(failure(error));
    }
    longestWriteMs = Math.max(longestWriteMs, elapsed());
  }
  elapsedMs.preferences = Math.round(performance.now() - writesStarted);
} catch (error) {
  errors.push(failure(error));
} finally {
  begin("dispose");
  try {
    store?.dispose();
  } catch (error) {
    errors.push(failure(error));
  }
}
process.stdout.write(
  JSON.stringify({ id, pubkey, errors, written, startLagMs, elapsedMs, longestWriteMs }),
);
