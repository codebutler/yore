import { fixturePromise } from "../../../std/testing/promise.ts";
import { required as requireFixture } from "../../../std/testing/required.ts";
import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeVfs } from "../../apps/internal/native-app-vfs.ts";
import { bunRealFileOperations } from "../../../platform/native/real-files.ts";
import { createRealFileSystem } from "./real-file-system.ts";
import { applicationVfs } from "./vfs-instance.ts";
import { bindFileSystem } from "./files-binding.ts";
import {
  ALIAS_EXPORT_REFUSAL,
  beginFileExports,
  prepareFileDragSnapshot,
} from "./file-transfer.ts";
import { encodeTransferZip } from "./transfer-zip-encode.ts";

function acceptedSnapshot(value: Awaited<ReturnType<typeof prepareFileDragSnapshot>>) {
  const snapshot = requireFixture(value, "expected a prepared file snapshot");
  if ("refused" in snapshot) throw new Error(snapshot.refused);
  return snapshot;
}

async function decode(bytes: Uint8Array): Promise<unknown> {
  const child = Bun.spawn(
    [
      "python3",
      "-c",
      "import io,sys,zipfile,json; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps({n:list(z.read(n)) for n in z.namelist()}))",
    ],
    { stdin: bytes, stdout: "pipe", stderr: "pipe" },
  );
  const [code, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  expect({ code, error }).toEqual({ code: 0, error: "" });
  return JSON.parse(output);
}

test("directory export shares an exact tree and portable ZIP, preserving literal names and empty directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-directory-export-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  await owner.init();
  const files = applicationVfs(owner);
  const release = bindFileSystem({ ...files, invalidate: owner.invalidate });
  const close = beginFileExports();
  try {
    await files.mkdir("/Home/Documents/Project.v1");
    await files.mkdir("/Home/Documents/Project.v1/空");
    await files.writeBlob(
      "/Home/Documents/Project.v1/notes",
      new Blob([new Uint8Array([0, 255, 128])], { type: "text/plain" }),
    );
    const snapshot = acceptedSnapshot(
      await prepareFileDragSnapshot(["/Home/Documents/Project.v1"]),
    );
    const children: unknown = expect.arrayContaining([
      { name: "notes", mime: "application/octet-stream", bytes: new Uint8Array([0, 255, 128]) },
      { name: "空", children: [] },
    ]);
    expect(snapshot.files).toEqual([
      {
        name: "Project.v1",
        children,
      },
    ]);
    expect(snapshot.download.name).toBe("Project.v1.zip");
    expect(
      await decode(
        requireFixture(snapshot, "directory-export.test.ts:58: expected snapshot").download.bytes,
      ),
    ).toEqual({
      "Project.v1/": [],
      "Project.v1/空/": [],
      "Project.v1/notes": [0, 255, 128],
    });
    const mixed = acceptedSnapshot(
      await prepareFileDragSnapshot([
        "/Home/Documents/Project.v1",
        "/Home/Documents/Project.v1/notes",
      ]),
    );
    expect(mixed.files.map((file) => file.name)).toEqual(["Project.v1", "notes"]);
    expect(mixed.download.name).toBe("Selected files.zip");
    const duplicate = acceptedSnapshot(
      await prepareFileDragSnapshot(["/Home/Documents/Project.v1", "/Home/Documents/Project.v1"]),
    );
    expect(duplicate.files.map((file) => file.name)).toEqual(["Project.v1", "Project.v1 (2)"]);
    await files.write("/Home/Documents/Project.v1/link", {
      type: "alias",
      target: "/Home/Documents/Project.v1",
    });
    expect(await prepareFileDragSnapshot(["/Home/Documents/Project.v1"])).toEqual({
      refused: ALIAS_EXPORT_REFUSAL,
    });
    expect(await prepareFileDragSnapshot(["/Home/Documents/Project.v1/link"])).toEqual({
      refused: ALIAS_EXPORT_REFUSAL,
    });
    expect(
      await prepareFileDragSnapshot([
        "/Home/Documents/Project.v1/notes",
        "/Home/Documents/Project.v1/link",
      ]),
    ).toEqual({ refused: ALIAS_EXPORT_REFUSAL });
    // Existing snapshots own their bytes even after the live tree changes.
    expect(
      await decode(
        requireFixture(snapshot, "directory-export.test.ts:91: expected snapshot").download.bytes,
      ),
    ).toEqual({
      "Project.v1/": [],
      "Project.v1/空/": [],
      "Project.v1/notes": [0, 255, 128],
    });
  } finally {
    await close();
    release();
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("ZIP rejects traversal and duplicate child names instead of ambiguous archives", async () => {
  const bytes = new Uint8Array();
  for (const name of ["..", "../escape", "/absolute", "a\\b", "nul\0name"]) {
    {
      expect(
        encodeTransferZip([{ name: "Folder", children: [{ name, mime: "", bytes }] }]),
      ).rejects.toThrow("Invalid transfer entry");
      await Promise.resolve();
    }
  }
  {
    expect(
      encodeTransferZip([
        {
          name: "Folder",
          children: [
            { name: "same", mime: "", bytes },
            { name: "same", children: [] },
          ],
        },
      ]),
    ).rejects.toThrow("Invalid transfer entry");
    await Promise.resolve();
  }
});

test("directory preparation retains its filesystem and shutdown waits for descendant reads", async () => {
  const root = await mkdtemp(join(tmpdir(), "yore-directory-owner-"));
  const owner = createNativeVfs({ rootDirectory: root, catalog: {} });
  await owner.init();
  const files = applicationVfs(owner);
  await files.mkdir("/Home/Documents/Project");
  await files.write("/Home/Documents/Project/notes", { type: "txt", body: "owned" });
  let finish!: () => void;
  let entered!: () => void;
  const reading = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let release = bindFileSystem({
    ...files,
    invalidate: owner.invalidate,
    async readBlob(path) {
      entered();
      await gate;
      return files.readBlob(path);
    },
  });
  const close = beginFileExports();
  try {
    const pending = prepareFileDragSnapshot(["/Home/Documents/Project"]);
    await reading;
    let ended = false;
    const closing = close().then(() => {
      ended = true;
    });
    release();
    release = bindFileSystem({
      ...files,
      invalidate: owner.invalidate,
      readBlob: () => {
        return fixturePromise(() => {
          throw new Error("replacement must not be used");
        });
      },
    });
    await Promise.resolve();
    expect(ended).toBe(false);
    finish();
    const snapshot = acceptedSnapshot(await pending);
    await closing;
    expect(
      await decode(
        requireFixture(snapshot, "directory-export.test.ts:169: expected snapshot").download.bytes,
      ),
    ).toEqual({
      "Project/": [],
      "Project/notes": Array.from(new TextEncoder().encode("owned")),
    });
    {
      expect(prepareFileDragSnapshot(["/Home/Documents/Project"])).rejects.toThrow(
        "session has ended",
      );
      await Promise.resolve();
    }
  } finally {
    finish();
    await close();
    release();
    await owner.dispose();
    await rm(root, { recursive: true });
  }
});

test("a folder with a link in it is not exported: the link may lead back to the folder", async () => {
  const home = await mkdtemp(join(tmpdir(), "yore-link-export-"));
  const release = bindFileSystem(
    createRealFileSystem({
      ops: { ...bunRealFileOperations(), homeDirectory: () => home },
      appDataRoot: join(home, ".data"),
      closed: { yore: [] },
    }),
  );
  const close = beginFileExports();
  try {
    await mkdir(join(home, "Desktop"));
    await writeFile(join(home, "Desktop/note.txt"), "note");
    await symlink(home, join(home, "Desktop/Home"));
    const refused = { refused: ALIAS_EXPORT_REFUSAL };
    expect(await prepareFileDragSnapshot([join(home, "Desktop")])).toEqual(refused);
    expect(await prepareFileDragSnapshot([join(home, "Desktop/Home")])).toEqual(refused);
    const note = acceptedSnapshot(await prepareFileDragSnapshot([join(home, "Desktop/note.txt")]));
    expect(note.download.name).toBe("note.txt");
  } finally {
    await close();
    release();
    await rm(home, { recursive: true, force: true });
  }
});
