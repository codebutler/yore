// Run with Bun from any directory. Pinned aarch64-linux outputs from nixmultiverse.com.
import { createPublicKey, verify, createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
const dir = new URL("./store/", import.meta.url);
await mkdir(dir, { recursive: true });
const roots = [
  "cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri",
  "ic0fd07z8wg57idmw7q7iy7dc7md6x72",
  "vrynwxc21yv9x77knpscy9fn66sx8f5x",
  "y8j0lcxhdhqizs3867izym4akqnf5aba",
  "5s439q7s8iin55ijdfrq37fgkrhcz8r5",
];
const key = createPublicKey({
  format: "der",
  type: "spki",
  key: Buffer.concat([
    Buffer.from("302a300506032b6570032100", "hex"),
    Buffer.from("6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=", "base64"),
  ]),
});
async function get(path) {
  const response = await fetch(new URL(path, "https://cache.nixos.org"));
  if (!response.ok) throw Error(path + " " + response.status);
  return Buffer.from(await response.arrayBuffer());
}
function nixHash(bytes) {
  const hash = createHash("sha256").update(bytes).digest();
  let value = BigInt("0x" + Buffer.from(hash).reverse().toString("hex"));
  let result = "";
  for (let i = 0; i < 52; i++, value >>= 5n)
    result = "0123456789abcdfghijklmnpqrsvwxyz"[Number(value & 31n)] + result;
  return "sha256:" + result;
}
// Index offsets directly from the authenticated NAR so unsigned .ls data is unnecessary.
function indexNar(bytes, root, digest, entries) {
  let offset = 0;
  function field() {
    const length = Number(bytes.readBigUInt64LE(offset));
    const start = offset + 8;
    offset = start + Math.ceil(length / 8) * 8;
    if (offset > bytes.length) throw Error("truncated NAR");
    return bytes.subarray(start, start + length);
  }
  function expect(s) {
    if (field().toString() !== s) throw Error("expected " + s);
  }
  function node(path) {
    expect("(");
    expect("type");
    const type = field().toString();
    if (type === "directory") {
      entries[path] = { type: "dir" };
      while (true) {
        const token = field().toString();
        if (token === ")") return;
        if (token !== "entry") throw Error(token);
        expect("(");
        expect("name");
        const name = field().toString();
        expect("node");
        node(path + "/" + name);
        expect(")");
      }
    } else if (type === "regular") {
      let token = field().toString();
      const executable = token === "executable";
      if (executable) {
        expect("");
        token = field().toString();
      }
      if (token !== "contents") throw Error(token);
      const start = offset + 8;
      const size = field().length;
      entries[path] = { type: "file", mode: executable ? 365 : 292, size, start, digest };
    } else if (type === "symlink") {
      expect("target");
      entries[path] = { type: "symlink", target: field().toString() };
    } else throw Error(type);
    expect(")");
  }
  expect("nix-archive-1");
  node(root);
}
const queue = new Set(roots),
  entries = { "/": { type: "dir" } };
for (const digest of queue) {
  const info = (await get("/" + digest + ".narinfo")).toString();
  const fields = Object.fromEntries(
    info
      .trim()
      .split("\n")
      .map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]),
  );
  const refs = (fields.References ?? "").split(" ").filter(Boolean);
  const fingerprint = [
    "1",
    fields.StorePath,
    fields.NarHash,
    fields.NarSize,
    refs.map((s) => "/nix/store/" + s).join(","),
  ].join(";");
  const sig = info.match(/^Sig: cache\.nixos\.org-1:(.+)$/m)?.[1];
  if (
    !fields.StorePath.startsWith("/nix/store/" + digest + "-") ||
    !sig ||
    !verify(null, Buffer.from(fingerprint), key, Buffer.from(sig, "base64"))
  )
    throw Error("bad signature " + digest);
  const file = Bun.file(new URL(digest + ".nar", dir));
  let bytes;
  if (await file.exists()) {
    bytes = Buffer.from(await file.arrayBuffer());
  } else {
    const compressed = await get("/" + fields.URL);
    const tool = { xz: "xz", zstd: "zstd", bzip2: "bzip2" }[fields.Compression];
    if (!tool) throw Error(fields.Compression);
    const proc = Bun.spawn([tool, "-dc"], { stdin: compressed, stdout: "pipe" });
    bytes = Buffer.from(await new Response(proc.stdout).arrayBuffer());
    if (await proc.exited) throw Error("decompression failed");
  }
  if (bytes.length !== Number(fields.NarSize) || nixHash(bytes) !== fields.NarHash)
    throw Error("bad NAR " + digest);
  const path = fields.StorePath.slice(10);
  indexNar(bytes, path, digest, entries);
  if (!(await file.exists())) await writeFile(new URL(digest + ".nar", dir), bytes);
  console.log(fields.StorePath);
  for (const ref of refs) queue.add(ref.slice(0, 32));
}
await writeFile(new URL("index.json", dir), JSON.stringify(entries));
