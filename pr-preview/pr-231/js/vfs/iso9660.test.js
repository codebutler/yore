// @ts-nocheck
import { test, expect } from "bun:test";
import { buildIso } from "./iso-builder.js";
import { parseIso } from "./iso9660.js";

const FILES = {
  "/A really long file name.txt": "hello from the long file",
  "/readme.md": "# readme",
  "/docs/nested file.txt": "nested content",
  "/docs/deeper/leaf.txt": "leaf",
};

function find(root, path) {
  let cur = root;
  for (const seg of path.replace(/^\/+/, "").split("/")) {
    cur = cur.children?.find((c) => c.name === seg);
    if (!cur) return null;
  }
  return cur;
}

function contentOf(image, node) {
  const off = node.lba * 2048;
  return new TextDecoder().decode(image.subarray(off, off + node.size));
}

test("Rock Ridge names win when present", async () => {
  const image = buildIso({ volumeLabel: "RRDISC", files: FILES, joliet: true, rockRidge: true });
  const iso = await parseIso(image);
  expect(iso.nameSource).toBe("rockridge");
  expect(iso.volumeLabel).toBe("RRDISC");
  expect(find(iso.root, "/A really long file name.txt")).toBeTruthy();
  const nested = find(iso.root, "/docs/nested file.txt");
  expect(nested.isDir).toBe(false);
  expect(contentOf(image, nested)).toBe("nested content");
  expect(find(iso.root, "/docs/deeper/leaf.txt")).toBeTruthy();
});

test("Joliet names used when no Rock Ridge", async () => {
  const image = buildIso({
    volumeLabel: "JolietDisc",
    files: FILES,
    joliet: true,
    rockRidge: false,
  });
  const iso = await parseIso(image);
  expect(iso.nameSource).toBe("joliet");
  expect(iso.volumeLabel).toBe("JolietDisc");
  expect(find(iso.root, "/A really long file name.txt")).toBeTruthy();
  expect(contentOf(image, find(iso.root, "/docs/deeper/leaf.txt"))).toBe("leaf");
});

test("bare primary names fall back, ;1 stripped", async () => {
  const image = buildIso({ volumeLabel: "PLAIN", files: FILES, joliet: false, rockRidge: false });
  const iso = await parseIso(image);
  expect(iso.nameSource).toBe("primary");
  expect(find(iso.root, "/README.MD")).toBeTruthy();
  const f = find(iso.root, "/A_REALLY_LONG_FILE_NAME.TXT");
  expect(f).toBeTruthy();
  expect(contentOf(image, f)).toBe("hello from the long file");
});

test("parses from a Blob source", async () => {
  const image = buildIso({ files: { "/x.txt": "x" } });
  const iso = await parseIso(new Blob([image]));
  expect(find(iso.root, "/x.txt")).toBeTruthy();
});

test("rejects a non-ISO buffer", async () => {
  await expect(parseIso(new Uint8Array(40000))).rejects.toMatchObject({ code: "ENOTISO" });
});
