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
