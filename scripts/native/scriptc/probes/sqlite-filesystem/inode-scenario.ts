import type {
  UserFsBackend,
  UserRecord,
} from "../../../../../sdk/system/files/internal/user-fs-contract.ts";

function expect(condition: boolean, label: string): void {
  if (!condition) throw new Error(label);
}
async function checkBinary(record: UserRecord): Promise<void> {
  const source = record.blobs;
  if (!Array.isArray(source)) throw new Error("Missing file Blob parts");
  const parts: Blob[] = [];
  for (const part of source) {
    if (!(part instanceof Blob)) throw new Error("Invalid file Blob part");
    parts.push(part);
  }
  const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
  expect(
    bytes.length === 3 && bytes[0] === 4 && bytes[1] === 0 && bytes[2] === 255,
    "File bytes changed",
  );
  const forks = record.forks;
  if (!forks || typeof forks !== "object" || !("rsrc" in forks) || !(forks.rsrc instanceof Blob))
    throw new Error("Missing resource fork");
  expect((await forks.rsrc.text()) === "resource\u0000雪", "Resource fork changed");
}

/** The real shared inode, codec, version-ledger and SQLite storage policy. */
export async function exerciseInodes(
  create: () => UserFsBackend,
  readOnly: boolean,
): Promise<void> {
  const fs = create();
  try {
    await fs.init();
    if (!readOnly) {
      await fs.mkdir("/Documents");
      const created = await fs.write("/Documents/note.txt", {
        type: "file",
        body: "first\u0000雪",
      });
      const version = await fs.checkpointById(created.id, "Before rewrite");
      if (!version) throw new Error("Checkpoint was not saved");
      await fs.writeById(created.id, { type: "file", body: "second" });
      const renamed = await fs.renameById(created.id, { name: "renamed.txt" });
      expect(renamed.id === created.id, "Rename replaced inode identity");
      const restored = await fs.restoreVersionById(created.id, version.vid);
      expect(
        restored.id === created.id && restored.body === "first\u0000雪",
        "Restore changed identity or content",
      );
      expect(
        (await fs.pathFor(created.id)) === "/Documents/renamed.txt",
        "Restore moved the inode",
      );
      const storage = new Uint8Array([99, 4, 0, 255, 99]);
      await fs.write("/Documents/classic.bin", {
        type: "file",
        blobs: [new Blob([storage.subarray(1, 4)], { type: "application/octet-stream" })],
        forks: {
          rsrc: new Blob(["resource\u0000雪"], { type: "application/x-mac-resource-fork" }),
        },
        mime: "application/octet-stream",
        size: 3,
      });
      storage.fill(8);
    }
    const text = await fs.read("/Documents/renamed.txt");
    expect(text.body === "first\u0000雪", "Persisted text changed");
    const versions = await fs.listVersionsById(text.id);
    expect(
      versions.some((version) => version.label === "Before rewrite"),
      "Named version disappeared",
    );
    await checkBinary(await fs.read("/Documents/classic.bin"));
  } finally {
    await fs.dispose();
  }
  console.log(
    readOnly
      ? "userFS reopen: text, versions, Blob parts and resource fork preserved"
      : "userFS write: real inode, rename, checkpoint and restore passed",
  );
}
