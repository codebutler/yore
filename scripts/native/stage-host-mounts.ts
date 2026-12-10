// Stage browser yore-host-mounts folder grants for a new native profile (#2706).
// Nonempty browser folder grants are never silently dropped: every grant must
// either be explicitly reauthorized to a real host directory, deferred for
// interactive native reauthorization, or explicitly dismissed.

import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { bytesToHex } from "../../sdk/std/hex.ts";
import {
  validateBrowserHostMountInventory,
  type BrowserHostMountInventory,
} from "../../sdk/platform/profile-bundle.ts";
import {
  readNativeHostMountStore,
  verifyHostDirectoryPath,
  writeNativeHostMountStore,
  type NativeHostMountRecord,
} from "./host-directory.ts";

export type HostMountReauthorizationDecision =
  | { readonly action: "reauthorize"; readonly path: string }
  | { readonly action: "defer" }
  | { readonly action: "dismiss" };

export type HostMountReauthorizationPolicy =
  | "defer-all"
  | Readonly<Record<string, HostMountReauthorizationDecision>>;

export type HostMountsReceiptStatus =
  | "absent"
  | "verified-empty"
  | "reauthorized"
  | "pending-reauthorization"
  | "dismissed";

export interface HostMountsImportReceipt {
  readonly schema: 1;
  readonly section: "host-mounts";
  readonly status: HostMountsReceiptStatus;
  readonly sha256: string;
  readonly authorizedCount: number;
  readonly pendingCount: number;
  readonly dismissedCount: number;
  readonly grants: readonly {
    readonly key: string;
    readonly name: string;
    readonly status: NativeHostMountRecord["status"];
  }[];
}

async function sha256Text(text: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return bytesToHex(digest);
}

/** Resolve all browser folder grants against the caller's explicit policy.
 * Refuses unresolved grants or unknown keys before touching the filesystem. */
export async function resolveHostMountGrants(
  hostMounts: BrowserHostMountInventory | undefined,
  policy: HostMountReauthorizationPolicy | undefined,
  now = Date.now(),
): Promise<readonly NativeHostMountRecord[]> {
  if (!hostMounts) {
    if (policy && policy !== "defer-all" && Object.keys(policy).length > 0)
      throw new Error(
        "Host mount reauthorization decisions supplied without a folder-grant inventory",
      );
    return [];
  }
  const validated = validateBrowserHostMountInventory(hostMounts);
  const byKey = new Map(validated.grants.map((grant) => [grant.key, grant]));
  if (policy && policy !== "defer-all") {
    for (const key of Object.keys(policy)) {
      if (!byKey.has(key))
        throw new Error(`Host mount reauthorization names an unknown grant key: ${key}`);
    }
  }
  if (!validated.grants.length) return [];

  const unresolved = validated.grants.filter((grant) => {
    if (policy === "defer-all") return false;
    return !policy || !(grant.key in policy);
  });
  if (unresolved.length)
    throw new Error(
      `Browser folder grants need native reauthorization: ${unresolved.map((grant) => grant.name ?? grant.key).join(", ")}`,
    );

  const records: NativeHostMountRecord[] = [];
  for (const grant of validated.grants) {
    const label = grant.name ?? grant.key;
    const decision: HostMountReauthorizationDecision | undefined =
      policy === "defer-all" ? { action: "defer" } : policy?.[grant.key];
    if (!decision) throw new Error(`Browser folder grant needs native reauthorization: ${label}`);
    if (decision.action === "reauthorize") {
      const canonical = await verifyHostDirectoryPath(decision.path);
      records.push({
        key: grant.key,
        name: basename(canonical) || label,
        status: "authorized",
        path: canonical,
        authorizedAt: now,
      });
    } else if (decision.action === "defer") {
      records.push({
        key: grant.key,
        name: label,
        status: "pending-reauthorization",
        importedAt: now,
      });
    } else {
      records.push({
        key: grant.key,
        name: label,
        status: "dismissed",
        dismissedAt: now,
      });
    }
  }
  return records;
}

function summarizeStatus(
  ownerPresent: boolean,
  records: readonly NativeHostMountRecord[],
): HostMountsReceiptStatus {
  if (!ownerPresent && !records.length) return "absent";
  if (!records.length) return "verified-empty";
  if (records.some((row) => row.status === "pending-reauthorization"))
    return "pending-reauthorization";
  if (records.some((row) => row.status === "authorized")) return "reauthorized";
  return "dismissed";
}

/** Stage resolved host-mount grants into a new private staging directory and
 * read back the written store before writing its receipt. */
export async function stageHostMountGrants(
  ownerPresent: boolean,
  hostMounts: BrowserHostMountInventory | undefined,
  outputDirectory: string,
  policy?: HostMountReauthorizationPolicy,
  now = Date.now(),
): Promise<HostMountsImportReceipt> {
  const records = await resolveHostMountGrants(hostMounts, policy, now);
  const root = resolve(outputDirectory);
  await mkdir(root, { mode: 0o700 });
  try {
    let payloadText = JSON.stringify({ schema: 1, grants: [] }) + "\n";
    if (records.length > 0) {
      const expected = { schema: 1 as const, grants: records };
      payloadText = await writeNativeHostMountStore(root, expected);
      const reread = await readNativeHostMountStore(root);
      if (!isDeepStrictEqual(reread, expected))
        throw new Error("Staged native host-mount store differs from expected grants");
    }
    const receipt: HostMountsImportReceipt = {
      schema: 1,
      section: "host-mounts",
      status: summarizeStatus(ownerPresent, records),
      sha256: await sha256Text(payloadText),
      authorizedCount: records.filter((row) => row.status === "authorized").length,
      pendingCount: records.filter((row) => row.status === "pending-reauthorization").length,
      dismissedCount: records.filter((row) => row.status === "dismissed").length,
      grants: records.map((row) => ({ key: row.key, name: row.name, status: row.status })),
    };
    await writeFile(join(root, "host-mounts-import-receipt.json"), JSON.stringify(receipt) + "\n");
    return receipt;
  } catch (error) {
    await rm(root, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
