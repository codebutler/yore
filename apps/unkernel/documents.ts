import * as Files from "../../sdk/system/files.ts";
import type { FolderQuery } from "../../sdk/lib/unkernel.ts";

export async function readDocuments({ op, path, offset = 0, length = 0 }: FolderQuery) {
  if (!path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "."))
    throw Error("EINVAL");
  const fullPath = Files.folder("documents") + (path === "/" ? "" : path);
  if (op === "list")
    return (await Files.list(fullPath))
      .filter((e) => e.name && e.type !== "alias")
      .map((e) => ({ name: e.name, type: e.type === "folder" ? "dir" : "file" }));
  const entry = await Files.stat(fullPath);
  if (!entry || entry.type === "alias") throw Error("ENOENT");
  if (entry.type === "folder") return { type: "dir" };
  const blob = await Files.readBlob(fullPath);
  if (op === "stat") return { type: "file", size: blob.size };
  return new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer());
}
