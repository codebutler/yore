// wire-model.ts — pure, view-agnostic helpers for the Wire P2P file-sharing
// app. No DOM / storage / network imports so it stays bun-testable
// (wire-model.test.ts) and loads cleanly headless. The reactive store
// (store.ts) and the toolkit view (view.ts) consume these; all the P2P /
// catalog / transfer logic lives in the sibling `apps/wire/*.js` services.

/** Human-readable byte size ("0 B" / "1.5 KB" / "16 MB"). Mirrors the classic
 *  app's fmtBytes exactly (0-decimal at >=10, else 1-decimal). */
export function fmtBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  const unit = u[i];
  if (unit === undefined) throw new RangeError(`Byte unit index ${String(i)} is out of range`);
  return v.toFixed(v >= 10 ? 0 : 1) + " " + unit;
}

/** "m:ss" duration from a seconds count; "" for falsy/non-finite. */
export function fmtTime(sec: number): string {
  if (!sec || !isFinite(sec)) return "";
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = (s % 60).toString().padStart(2, "0");
  return String(m) + ":" + r;
}

/** A per-second speed label from a bytes/sec rate; "" when there's no rate. */
export function fmtSpeed(bps: number): string {
  if (!bps) return "";
  return fmtBytes(bps) + "/s";
}

/** The human status label for a transfer record's status. */
export function statusLabel(
  status: string,
  queuePos?: number,
  errorCode?: string,
  checkedBy: "hash" | "size" | null = "hash",
): string {
  switch (status) {
    case "queued":
      return queuePos ? `Queued #${String(queuePos)}` : "Queued";
    case "transferring":
      return "Transferring";
    case "proving":
      return "Verifying…";
    case "paused":
      return errorCode === "EUNPROVEN" ? "Unverified" : "Paused";
    case "complete":
      // Without a hash nothing says that the content is what was offered.
      if (checkedBy === "hash") return "Complete";
      return checkedBy === "size" ? "Size checked" : "Not checked";
    case "cancelled":
      return "Cancelled";
    case "failed":
      return "Failed" + (errorCode ? ` (${errorCode})` : "");
    default:
      return status || "";
  }
}

/** Format a wire:// link for a peer's file path. */
export function formatWireLink(pubkey: string, path: string): string {
  return "wire://" + pubkey + "/" + encodeURIComponent(path);
}

export interface WireLink {
  pubkey: string;
  path: string;
}

/** Parse a wire://<pubkey>/<encodedPath> link; null when malformed. */
export function parseWireLink(url: string): WireLink | null {
  const m = /^wire:\/\/([0-9a-fA-F]+)\/(.+)$/.exec(url || "");
  if (!m) return null;
  const [, pubkey, encodedPath] = m;
  if (!pubkey || !encodedPath) return null;
  return { pubkey, path: decodeURIComponent(encodedPath) };
}

/** The "N result(s)" / "N contact(s)" style count label. */
export function countLabel(n: number, singular: string, plural = singular + "s"): string {
  return `${String(n)} ${n === 1 ? singular : plural}`;
}
