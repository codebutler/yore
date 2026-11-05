// Deterministic pubkey → color mapping for multi-user cursor rendering.
// Same palette + hash that Paint's share.js shipped with so existing
// boards keep the same per-user colors after the substrate rewrite.

const CURSOR_COLORS = ["#e91e63", "#3f51b5", "#00bcd4", "#ff9800", "#9c27b0", "#4caf50", "#795548"];

/** The colour a collaborator's cursor is drawn in, the same on every desktop for one public key. */
export function cursorColorForPubkey(pubkey: string) {
  let h = 0;
  const s = String(pubkey || "");
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  const color = CURSOR_COLORS[Math.abs(h) % CURSOR_COLORS.length];
  if (color === undefined) throw new Error("Cursor color palette is empty");
  return color;
}
