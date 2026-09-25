// Server store — the recursive VFS walk behind the Files tree panel, and the
// Live KV row reconciliation (live values + deleted-but-versioned rows).
// DOM-free (VFS + net-web storage only): headless-importable per the
// bun-test rule. See .claude/rules/gui-apps.md "Views are UI-only".

import { list as vfsList } from "../../../sdk/system/files.ts";
import { kvSnapshot, kvVersionedKeys } from "../../../sdk/system/web/storage.ts";

export interface FileTreeNode {
  id: string;
  label: string;
  icon: string;
  children?: FileTreeNode[];
}

export async function buildFileNodes(dir: string): Promise<FileTreeNode[]> {
  let entries: { type: string; path: string; name: string; icon?: string }[] = [];
  try {
    entries = (await vfsList(dir)) as { type: string; path: string; name: string; icon?: string }[];
  } catch {}
  const folders = entries
    .filter((e) => e.type === "folder")
    .sort((a, b) => a.name.localeCompare(b.name));
  const files = entries
    .filter((e) => e.type !== "folder")
    .sort((a, b) => a.name.localeCompare(b.name));
  const nodes: FileTreeNode[] = [];
  for (const f of folders) {
    nodes.push({
      id: f.path,
      label: f.name,
      icon: "px-folder",
      children: await buildFileNodes(f.path),
    });
  }
  for (const p of files) {
    nodes.push({ id: p.path, label: p.name, icon: p.icon || "px-file-text" });
  }
  return nodes;
}

export interface KvRow {
  k: string;
  val: string;
  deleted: boolean;
}

// Keys with history but no live value (deleted / cleared) render as dimmed
// recovery rows — history is the whole point of keeping them visible after a
// misclicked Delete.
export async function loadKvRows(): Promise<KvRow[]> {
  let snap: Record<string, unknown> = {};
  try {
    snap = { ...(await kvSnapshot()) };
  } catch {}
  let versionedKeys: string[] = [];
  try {
    versionedKeys = await kvVersionedKeys();
  } catch {}
  const live = Object.keys(snap);
  const deleted = versionedKeys.filter((k) => !(k in snap));
  return [...live, ...deleted].sort().map((k) => ({
    k,
    val: k in snap ? String(snap[k]) : "(deleted)",
    deleted: !(k in snap),
  }));
}
