// Invite mint/parse for folder-sync. Thin wrap over collab invite crypto,
// with optional read-only role and write-capability parameters.

import { buildJoinUrl, parseJoinParams, randomSecret, roomIdForSecret } from "../invite.ts";
import { SCHEME, type ShareRole } from "./internal/protocol.ts";

export { randomSecret, roomIdForSecret, parseJoinParams };
export type { ShareRole };

const HEX_64 = /^[0-9a-f]{64}$/i;

/** What a share is called when its invite does not say. */
export const DEFAULT_SHARE_NAME = "Shared Sync";

/** A share's name as an invite carries it, or null when it is not one plain
 *  folder name (somebody else wrote it, and it names a folder here). */
function plainShareName(raw: string | null | undefined): string | null {
  const name = raw?.trim() ?? "";
  return /^[^./\\\p{C}][^/\\\p{C}]{0,79}$/u.test(name) ? name : null;
}

export interface BuildSyncJoinOptions {
  /** Invite role: `"read-write"` (default) or `"read-only"`. */
  readonly role?: ShareRole;
  /** Share write-capability private key (hex) carried by read-write invites. */
  readonly writeKey?: string;
  /** Share write-capability public key (hex) carried by read-only invites for enforcement. */
  readonly writePubkey?: string;
  /** The folder's name, shown to who follows the link. */
  readonly name?: string;
}

export interface ParsedSyncJoinParams {
  readonly secret: string;
  readonly hostPubkey: string;
  readonly role: ShareRole;
  readonly writeKey?: string;
  readonly writePubkey?: string;
  readonly name?: string;
}

export function buildSyncJoinUrl(
  secret: string,
  hostPubkey: string,
  options: BuildSyncJoinOptions = {},
): string {
  const base = buildJoinUrl({ scheme: SCHEME, secret, hostPubkey });
  const role = options.role ?? "read-write";
  const url = new URL(base);
  const name = plainShareName(options.name);
  if (name) url.searchParams.set("n", name);
  if (role === "read-only") {
    url.searchParams.set("r", "ro");
    if (options.writePubkey && HEX_64.test(options.writePubkey)) {
      url.searchParams.set("wp", options.writePubkey.toLowerCase());
    }
    return url.toString();
  }
  if (options.writeKey && HEX_64.test(options.writeKey)) {
    url.searchParams.set("w", options.writeKey.toLowerCase());
  }
  return url.toString();
}

export function parseSyncJoinParams(url: URL | null | undefined): ParsedSyncJoinParams | null {
  const base = parseJoinParams(url);
  if (!base || !url) return null;
  const rawRole = url.searchParams.get("r");
  if (rawRole !== null && rawRole !== "rw" && rawRole !== "ro") return null;
  const role: ShareRole = rawRole === "ro" ? "read-only" : "read-write";
  const rawWriteKey = url.searchParams.get("w");
  const rawWritePubkey = url.searchParams.get("wp");
  if (rawWriteKey !== null && !HEX_64.test(rawWriteKey)) return null;
  if (rawWritePubkey !== null && !HEX_64.test(rawWritePubkey)) return null;
  // Never propagate a write private key when the invite explicitly specifies read-only.
  const writeKey = role === "read-write" && rawWriteKey ? rawWriteKey.toLowerCase() : undefined;
  const writePubkey = rawWritePubkey ? rawWritePubkey.toLowerCase() : undefined;
  const name = plainShareName(url.searchParams.get("n"));
  return {
    secret: base.secret,
    hostPubkey: base.hostPubkey,
    role,
    ...(writeKey ? { writeKey } : {}),
    ...(writePubkey ? { writePubkey } : {}),
    ...(name ? { name } : {}),
  };
}

export async function mintInvite(
  hostPubkey: string,
  options: BuildSyncJoinOptions = {},
): Promise<{
  secret: string;
  roomId: string;
  url: string;
}> {
  const secret = randomSecret();
  const roomId = await roomIdForSecret(secret);
  const url = buildSyncJoinUrl(secret, hostPubkey, options);
  return { secret, roomId, url };
}
