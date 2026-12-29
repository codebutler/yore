import { expect, test } from "bun:test";
import { Glob } from "bun";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../../..");
/**
 * Remaining raw signing has an external format or a separate migration owner,
 * or is a test fixture that signs only with keys it has just generated.
 */
const RAW_SIGNERS: Record<string, string> = {
  "sdk/system/identity.ts": "public Identity.sign, guarded against system transcripts",
  "sdk/system/identity/internal/system-signature.ts": "the sole system signing helper",
  "sdk/system/nostr/internal/ensure.ts": "Nostr event id",
  "sdk/system/nostr/internal/blossom.ts": "Blossom Nostr event id",
  "sdk/system/chat/internal/protocol.ts": "canonical.ts, chat envelope sigv 2",
  "sdk/system/sync/internal/sign.ts": "canonical.ts, sync protocol v2",
  "sdk/system/mail/internal/protocol.ts": "canonical.ts, Mail envelope and proof",
  "sdk/system/profile-migration/internal/bundle-signature.ts":
    "a system transcript over a profile archive, signed with the identity that is in it",
  "sdk/net/yorenews/internal/testing.ts":
    "test fixture: signs as Identity.sign with a keypair it just generated, never the desktop identity",
};

const KEY_IMPL = "sdk/system/identity/internal/keys.ts";

function nobleSignerImport(source: string): boolean {
  for (const match of source.matchAll(
    /\bimport\s*\{([^}]*)\}\s*from\s*["'][^"']*noble-secp[^"']*["']/g,
  )) {
    for (const specifier of match[1].split(",")) {
      const named = /^\s*schnorr(?:\s+as\s+([\w$]+))?\s*$/.exec(specifier);
      if (!named) continue;
      const local = named[1] || "schnorr";
      if (new RegExp(`\\b${local}\\s*\\.\\s*sign(?:Async)?\\s*\\(`).test(source)) return true;
    }
  }
  for (const match of source.matchAll(
    /\bimport\s+\*\s+as\s+([\w$]+)\s+from\s*["'][^"']*noble-secp[^"']*["']/g,
  )) {
    const local = match[1];
    if (
      new RegExp(`\\b${String(local)}\\s*\\.\\s*schnorr\\s*\\.\\s*sign(?:Async)?\\s*\\(`).test(
        source,
      )
    )
      return true;
  }
  return false;
}

function unapprovedUses(path: string, source: string): string[] {
  if (path === KEY_IMPL) return [];
  const violations: string[] = [];
  if (/\bsignBytes\b/.test(source) && !(path in RAW_SIGNERS)) violations.push("signBytes");
  if (nobleSignerImport(source)) violations.push("noble schnorr.sign");
  return violations;
}

test("system credentials cannot gain a new raw signer", async () => {
  const actualRaw: string[] = [];
  const violations: string[] = [];
  for (const dir of ["sdk", "apps", "shell"]) {
    for await (const file of new Glob("**/*.{ts,tsx}").scan({ cwd: resolve(ROOT, dir) })) {
      if (/\.test\.tsx?$/.test(file)) continue;
      const path = `${dir}/${file}`;
      const source = await Bun.file(resolve(ROOT, path)).text();
      if (path !== KEY_IMPL && /\bsignBytes\b/.test(source)) actualRaw.push(path);
      for (const violation of unapprovedUses(path, source))
        violations.push(`${path}: ${violation}`);
    }
  }
  expect(actualRaw.sort()).toEqual(Object.keys(RAW_SIGNERS).sort());
  expect(violations).toEqual([]);
  expect(Object.values(RAW_SIGNERS).every(Boolean)).toBe(true);
});

test("aliased raw signing and direct noble signing fixtures fail the guard", () => {
  const path = "sdk/system/shell-server/internal/evasion.ts";
  expect(
    unapprovedUses(
      path,
      'import { signBytes as raw } from "../../identity/internal/keys.ts"; raw(key, message)',
    ),
  ).toEqual(["signBytes"]);
  expect(
    unapprovedUses(
      path,
      'import { schnorr } from "../../../../vendor/noble-secp/noble-secp.mjs"; schnorr.sign(message, key)',
    ),
  ).toEqual(["noble schnorr.sign"]);
  expect(
    unapprovedUses(
      path,
      'import { schnorr as raw } from "../../../../vendor/noble-secp/noble-secp.mjs"; raw.signAsync(message, key)',
    ),
  ).toEqual(["noble schnorr.sign"]);
  expect(
    unapprovedUses(
      path,
      'import * as noble from "../../../../vendor/noble-secp/noble-secp.mjs"; noble.schnorr.sign(message, key)',
    ),
  ).toEqual(["noble schnorr.sign"]);
});
