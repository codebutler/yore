// What every app reads is in one folder, which builds running side by side
// fill: a file is put there whole, and one already there is left alone.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

function same(from: string, bytes: Uint8Array, to: string): boolean {
  try {
    return statSync(to).size === statSync(from).size && readFileSync(to).equals(bytes);
  } catch {
    return false;
  }
}

export function shareAssets(from: string, to: string): void {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const source = join(from, name);
    const target = join(to, name);
    // Followed: a link into the source tree would name nothing where it goes.
    if (statSync(source).isDirectory()) {
      shareAssets(source, target);
      continue;
    }
    const bytes = readFileSync(source);
    if (same(source, bytes, target)) continue;
    const next = `${target}.${String(process.pid)}.new`;
    try {
      writeFileSync(next, bytes, { mode: 0o644 });
      renameSync(next, target);
    } finally {
      rmSync(next, { force: true });
    }
  }
}
