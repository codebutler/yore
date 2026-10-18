// Stage an encrypted browser identity in a new native profile section. The
// caller keeps the passphrase off command lines and owns final activation.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bytesToHex } from "../../sdk/std/hex.ts";
import { openIdentityTransfer } from "../../sdk/system/identity/internal/identity-transfer.ts";
import { createNativeIdentity } from "./desktop.ts";

const MAX_SOURCE_BYTES = 1024 * 1024;

/** Authenticate before creating a staging root. Any later failure removes
 * only the directory created here, never an existing profile or source. */
export async function stageIdentityTransfer(
  sourceFile: string,
  passphrase: string,
  outputDirectory: string,
): Promise<void> {
  const source = Bun.file(resolve(sourceFile));
  if (!(await source.exists())) throw new Error("Identity transfer source file does not exist");
  if (source.size > MAX_SOURCE_BYTES) throw new TypeError("Identity transfer is too large");
  const text = await source.text();
  if (text.length > MAX_SOURCE_BYTES) throw new TypeError("Identity transfer is too large");
  const { identity, neighbors } = await openIdentityTransfer(text, passphrase);
  const digest = bytesToHex(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  );
  const root = resolve(outputDirectory);
  await mkdir(root, { mode: 0o700 });
  let storage: ReturnType<typeof createNativeIdentity> | undefined;
  const failures: unknown[] = [];
  try {
    storage = createNativeIdentity(root);
    await storage.setIdentity(identity);
    if (neighbors) await storage.writeNeighborIdentity(neighbors);
    const reread = await storage.getIdentity();
    const rereadNeighbors = await storage.readNeighborIdentity();
    if (
      !reread ||
      !(reread.nostrPrivKey instanceof Uint8Array) ||
      bytesToHex(reread.nostrPrivKey) !== bytesToHex(identity.nostrPrivKey) ||
      JSON.stringify({ ...reread, nostrPrivKey: null }) !==
        JSON.stringify({ ...identity, nostrPrivKey: null }) ||
      JSON.stringify(rereadNeighbors) !== JSON.stringify(neighbors)
    )
      throw new Error("Staged identity differs from its encrypted export");
    await writeFile(
      join(root, "identity-import-receipt.json"),
      JSON.stringify({
        schema: 1,
        section: "identity",
        sha256: digest,
        pubkey: identity.nostrPubkey,
      }) + "\n",
    );
  } catch (error) {
    failures.push(error);
  }
  if (storage)
    try {
      storage.dispose();
    } catch (error) {
      failures.push(error);
    }
  if (failures.length) {
    try {
      await rm(root, { recursive: true, force: true });
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    throw new AggregateError(failures, "Identity staging failed");
  }
}
