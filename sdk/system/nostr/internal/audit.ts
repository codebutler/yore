import { serviceStorageHost } from "../../../platform/service-storage-host.ts";

// Local audit log of Blossom (and future) media uploads. The host owns durable
// transactions; this module owns upload history and deletion policy.
export interface UploadAuditRow {
  /** Stable row id (uuid). */
  id: string;
  sha256: string;
  url: string;
  /** Blossom server origin, e.g. https://cdn.example.com */
  server: string;
  mime: string;
  size: number;
  uploadedAt: number;
  /** App id that performed the upload (chirp, settings-yorenet, …). */
  sourceApp: string;
  /** Set when a delete was requested successfully on this server. */
  deletedAt?: number;
}

function newId(): string {
  const randomUUID = Reflect.get(crypto, "randomUUID");
  if (typeof randomUUID === "function") return Reflect.apply(randomUUID, crypto, []);
  const buf = new Uint8Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Append a successful upload. Returns the stored row after commit. */
export async function recordUpload(
  input: Omit<UploadAuditRow, "id" | "deletedAt">,
): Promise<UploadAuditRow> {
  const row: UploadAuditRow = { ...input, id: newId() };
  await serviceStorageHost().transaction("nostr", ["uploads"], "readwrite", async (tx) => {
    await tx.put("uploads", row.id, row);
  });
  return row;
}

/** Newest first. Includes deleted rows unless `includeDeleted` is false. */
export async function listUploads(opts?: { includeDeleted?: boolean }): Promise<UploadAuditRow[]> {
  const rows = await serviceStorageHost().transaction(
    "nostr",
    ["uploads"],
    "readonly",
    async (tx) => (await tx.entries("uploads")).map(([, row]) => row as UploadAuditRow),
  );
  const filtered = opts?.includeDeleted === false ? rows.filter((row) => !row.deletedAt) : rows;
  return filtered.sort((a, b) => b.uploadedAt - a.uploadedAt);
}

export async function getUpload(id: string): Promise<UploadAuditRow | null> {
  return serviceStorageHost().transaction(
    "nostr",
    ["uploads"],
    "readonly",
    async (tx) => (await tx.get("uploads", id)) as UploadAuditRow | null,
  );
}

/** Mark a row deleted after a successful Blossom DELETE (keeps history). */
export async function markUploadDeleted(id: string, deletedAt = Date.now()): Promise<void> {
  await serviceStorageHost().transaction("nostr", ["uploads"], "readwrite", async (tx) => {
    const row = (await tx.get("uploads", id)) as UploadAuditRow | null;
    if (row) await tx.put("uploads", id, { ...row, deletedAt });
  });
}

/** Hard-remove the audit row (does not call Blossom). */
export async function removeUploadRow(id: string): Promise<void> {
  await serviceStorageHost().transaction("nostr", ["uploads"], "readwrite", async (tx) => {
    await tx.delete("uploads", id);
  });
}
