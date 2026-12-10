// Pure path helpers for the VFS ↔ Emscripten FS bridge (sdk/lib/wasm-fs.ts).
// Leaf module — no DOM, no storage — so it stays bun-testable.

/**
 * Every parent directory of a root-relative file path, shallowest
 * first: "A/B/C.TXT" → ["A", "A/B"].
 * @param {string} rel
 */
export function parentDirs(rel: string) {
  const parts = (rel || "").split("/");
  parts.pop();
  const out: string[] = [];
  let cur = "";
  for (const seg of parts) {
    if (!seg) continue;
    cur = cur ? cur + "/" + seg : seg;
    out.push(cur);
  }
  return out;
}
