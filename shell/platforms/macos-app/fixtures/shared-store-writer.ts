// One "app" of shared-store.test.ts's two-process race: at the agreed
// moment it opens the shared store on a (possibly empty) root, creates the
// identity the way the desktop's loadOrCreate does (read; none → make one,
// store it, read back what was stored) and writes 200 settings of its own.
// It prints the identity it ended up holding and every error it met.
import { randomBytes } from "node:crypto";
import { bunSqliteFileHost } from "../../../../sdk/system/files/internal/backends/bun-sqlite-host.ts";
import { openSharedYoreStore } from "../shared-store.ts";

const [root, id, startAt] = process.argv.slice(2);
if (!root || !id || !startAt) throw new Error("usage: shared-store-writer <root> <id> <startAt>");
const errors: string[] = [];
while (Date.now() < Number(startAt)) await Bun.sleep(1);
const store = openSharedYoreStore(root, bunSqliteFileHost);
let pubkey = "";
try {
  let record = await store.identity.getIdentity();
  if (!record) {
    const key = new Uint8Array(randomBytes(32));
    await store.identity.setIdentity({
      nostrPrivKey: key,
      nostrPubkey: Buffer.from(randomBytes(32)).toString("hex"),
      screenName: null,
    });
    record = await store.identity.getIdentity();
  }
  pubkey = record?.nostrPubkey ?? "";
  for (let n = 0; n < 200; n++) {
    try {
      store.preferences.local.set(`yore.race.${id}.${String(n)}`, String(n));
    } catch (error) {
      errors.push(String(error));
    }
  }
} catch (error) {
  errors.push(String(error));
} finally {
  store.dispose();
}
process.stdout.write(JSON.stringify({ pubkey, errors }));
