import { expect, test } from "bun:test";
import { Glob } from "bun";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
/** Remaining raw signing has an external format or a separate migration owner. */
const RAW_SIGNERS: Record<string, string> = {
  "sdk/system/identity.ts": "public Identity.sign, guarded against system transcripts",
  "sdk/system/identity/internal/system-signature.ts": "the sole system signing helper",
  "sdk/system/nostr/internal/ensure.ts": "Nostr event id",
  "sdk/system/nostr/internal/blossom.ts": "Blossom Nostr event id",
  "sdk/net/chat/internal/protocol.ts": "Buzz canonical object",
  "sdk/system/sync/internal/sign.ts": "sync canonical object",
  "sdk/system/mail/internal/protocol.ts": "Mail envelope and proof, owned by #2133",
  "sdk/system/mail/internal/presence.ts": "Mail presence, owned by #2133",
};

test("system credentials cannot gain a new raw signBytes caller", async () => {
  const actual: string[] = [];
  for (const dir of ["sdk", "apps", "shell"]) {
    for await (const file of new Glob("**/*.ts").scan({ cwd: resolve(ROOT, dir) })) {
      if (file.endsWith(".test.ts")) continue;
      const path = `${dir}/${file}`;
      if (path === "sdk/system/identity/internal/keys.ts") continue;
      if (/\bsignBytes\s*\(/.test(await Bun.file(resolve(ROOT, path)).text())) actual.push(path);
    }
  }
  expect(actual.sort()).toEqual(Object.keys(RAW_SIGNERS).sort());
  expect(Object.values(RAW_SIGNERS).every(Boolean)).toBe(true);
});
