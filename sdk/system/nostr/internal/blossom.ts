// sdk/system/nostr/internal/blossom.ts — BUD-02 upload / delete with kind 24242 Nostr auth.
// Appends to the local audit log on success. Settings → YoreNet Delete calls
// blossomDelete().

import { systemPreference } from "../../../platform/system-preferences.ts";
import { loadOrCreate, requireCurrent, signBytes } from "../../identity/internal/keys.ts";
import { bytesToHex, hexToBytes } from "../../../std/hex.ts";
import { recordUpload, markUploadDeleted, getUpload, type UploadAuditRow } from "./audit.ts";
import { DEFAULT_BLOSSOM_SERVERS } from "./relays.ts";
import { isMockNostrEnabled } from "./mock.ts";
import { localOriginUpload } from "./local-upload.ts";
import { readLocalStorage, writeLocalStorage } from "../../../platform/storage.ts";

const SERVERS_KEY = systemPreference("yore.nostr.blossomServers");

const enc = new TextEncoder();

/** The Blossom servers media is uploaded to, in the order tried. */
export function blossomServers(): string[] {
  try {
    const raw = readLocalStorage(SERVERS_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((x) => typeof x === "string")) return parsed;
    }
  } catch {
    /* defaults */
  }
  return [...DEFAULT_BLOSSOM_SERVERS];
}

/** Sets the Blossom servers, in the order to try them (the defaults when empty). */
export function setBlossomServers(urls: string[]): void {
  writeLocalStorage(SERVERS_KEY, JSON.stringify(urls));
}

async function sha256Hex(buf: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return bytesToHex(new Uint8Array(digest));
}

/** Build Authorization: Nostr <base64 event> for Blossom BUD-01/02. */
export async function blossomAuthHeader(
  method: "upload" | "delete",
  sha256: string,
  server: string,
): Promise<string> {
  await loadOrCreate();
  const me = requireCurrent();
  const now = Math.floor(Date.now() / 1000);
  const tags: string[][] = [
    ["t", method === "upload" ? "upload" : "delete"],
    ["x", sha256],
    ["expiration", String(now + 60)],
  ];
  // Some servers also want server URL in `u` — include when known.
  if (server)
    tags.push(["u", server.replace(/\/$/, "") + (method === "upload" ? "/upload" : "/" + sha256)]);
  const unsigned = {
    pubkey: me.nostrPubkey,
    created_at: now,
    kind: 24242,
    tags,
    content: "",
  };
  const idPayload = JSON.stringify([
    0,
    unsigned.pubkey,
    unsigned.created_at,
    unsigned.kind,
    unsigned.tags,
    unsigned.content,
  ]);
  const idBytes = await crypto.subtle.digest("SHA-256", enc.encode(idPayload));
  const id = bytesToHex(new Uint8Array(idBytes));
  const sig = bytesToHex(await signBytes(me.nostrPrivKey, hexToBytes(id)));
  const event = { ...unsigned, id, sig };
  let bin = "";
  const json = JSON.stringify(event);
  for (let i = 0; i < json.length; i++) bin += String.fromCharCode(json.charCodeAt(i) & 0xff);
  const b64 = btoa(bin);
  return "Nostr " + b64;
}

export interface BlossomUploadResult {
  sha256: string;
  url: string;
  server: string;
  mime: string;
  size: number;
  audit: UploadAuditRow;
}

/** Upload bytes to the first Blossom server that accepts them. */
export async function blossomUpload(
  blob: Blob,
  opts: { sourceApp: string; mime?: string; servers?: string[] } = { sourceApp: "chirp" },
): Promise<BlossomUploadResult> {
  const buf = await blob.arrayBuffer();
  const sha256 = await sha256Hex(buf);
  const mime = opts.mime || blob.type || "application/octet-stream";
  const servers = opts.servers || blossomServers();

  if (isMockNostrEnabled()) {
    const server = servers[0] || "https://mock.blossom.local";
    const url = `${server.replace(/\/$/, "")}/${sha256}`;
    const audit = await recordUpload({
      sha256,
      url,
      server,
      mime,
      size: blob.size,
      uploadedAt: Date.now(),
      sourceApp: opts.sourceApp,
    });
    return { sha256, url, server, mime, size: blob.size, audit };
  }

  let lastErr: unknown;
  for (const server of servers) {
    const origin = server.replace(/\/$/, "");
    try {
      const auth = await blossomAuthHeader("upload", sha256, origin);
      const res = await fetch(origin + "/upload", {
        method: "PUT",
        headers: {
          Authorization: auth,
          "Content-Type": mime,
          "Content-Length": String(blob.size),
        },
        body: blob,
      });
      if (!res.ok) {
        lastErr = new Error(`Blossom ${origin} upload ${String(res.status)}`);
        continue;
      }
      let url = origin + "/" + sha256;
      try {
        const j: unknown = await res.json();
        if (j && typeof j === "object" && "url" in j && typeof j.url === "string" && j.url)
          url = j.url;
      } catch {
        /* use hash URL */
      }
      const audit = await recordUpload({
        sha256,
        url,
        server: origin,
        mime,
        size: blob.size,
        uploadedAt: Date.now(),
        sourceApp: opts.sourceApp,
      });
      return { sha256, url, server: origin, mime, size: blob.size, audit };
    } catch (e) {
      lastErr = e;
    }
  }
  // Escape hatch B — same-origin SW upload when every public Blossom host fails.
  try {
    const local = await localOriginUpload(blob, { sourceApp: opts.sourceApp, mime });
    return {
      sha256: local.sha256,
      url: local.url,
      server: local.server,
      mime: local.mime,
      size: local.size,
      audit: local.audit,
    };
  } catch (e) {
    // Propagate the original acquired failure; wrapping would change error identity.
    // oxlint-disable-next-line typescript/only-throw-error
    throw lastErr || e || new Error("Blossom upload failed on all servers");
  }
}

/** Delete a blob by audit row id (BUD-02 DELETE). Marks audit on success. */
export async function blossomDelete(auditId: string): Promise<void> {
  const row = await getUpload(auditId);
  if (!row) throw new Error("upload audit row not found");
  if (row.deletedAt) return;

  if (isMockNostrEnabled()) {
    await markUploadDeleted(auditId);
    return;
  }

  const origin = row.server.replace(/\/$/, "");
  const auth = await blossomAuthHeader("delete", row.sha256, origin);
  const res = await fetch(origin + "/" + row.sha256, {
    method: "DELETE",
    headers: { Authorization: auth },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Blossom delete failed: ${String(res.status)}`);
  }
  await markUploadDeleted(auditId);
}
