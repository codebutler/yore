import { expect, test } from "bun:test";
import { transferZip } from "./transfer-zip.ts";

test("multi-file transfer ZIP is readable by an independent decoder with exact Unicode and binary bytes", async () => {
  const files = [
    { name: "é.bin", mime: "application/octet-stream", bytes: new Uint8Array([0, 255, 128, 3]) },
    { name: "empty", mime: "application/octet-stream", bytes: new Uint8Array() },
  ];
  const archive = await transferZip(files);
  const process = Bun.spawn(
    [
      "python3",
      "-c",
      "import sys,io,zipfile,json; z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())); print(json.dumps({n:list(z.read(n)) for n in z.namelist()}))",
    ],
    { stdin: archive.bytes, stdout: "pipe", stderr: "pipe" },
  );
  const [code, output, error] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  expect({ code, error }).toEqual({ code: 0, error: "" });
  expect(JSON.parse(output)).toEqual({ "é.bin": [0, 255, 128, 3], empty: [] });
});

test("real worker preserves the established ZIP bytes across chunked CRC and nested Unicode paths", async () => {
  const bytes = new Uint8Array(131073);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251;
  const original = bytes.slice();
  const archive = await transferZip([
    { name: "é.bin", mime: "application/octet-stream", bytes: bytes.subarray(3, 131070) },
    {
      name: "Folder",
      children: [
        { name: "空", children: [] },
        { name: "notes.txt", mime: "text/plain", bytes: new TextEncoder().encode("Hello ZIP.\n") },
      ],
    },
  ]);
  // Captured from the unchanged encoder through the real browser worker;
  // Python zipfile independently validated every path and payload byte.
  expect(new Bun.CryptoHasher("sha256").update(archive.bytes).digest("hex")).toBe(
    "55c5bc5f95b981ee30deea1160bf751c6ac88f84fe70779771612bb47fd3f4eb",
  );
  expect(archive.bytes.length).toBe(131484);
  expect(bytes).toEqual(original);
});
