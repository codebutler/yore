// produce.mjs — a real Nix binary-cache PRODUCER (#74, docs/linux.md §3, Phase
// E/N2-proper). The substituter (js/linux/nix-substitute.js) is the consumer;
// this is the other half — it turns wasm32-linux-musl program outputs into an
// on-disk binary cache laid out exactly like cache.nixos.org:
//
//   <out>/nix-cache-info
//   <out>/<storehash>.narinfo          (StorePath, URL, Compression: xz,
//                                        FileHash/Size, NarHash/Size, References,
//                                        Sig — Ed25519-signed)
//   <out>/nar/<filehash>.nar.xz        (the xz-compressed NAR)
//
// It reuses the SAME primitives the consumer verifies with — nar.js (encode),
// nix-base32, nix-substitute's narHash, nix-signature's fingerprint — so the
// produce↔consume loop is closed against one implementation. Runs in node/bun
// (system `xz` for compression, which the browser can't do); the pure helpers
// it imports from js/linux/ load fine under node.
//
// CLI:  bun produce.mjs <out-dir> [more.wasm ...]   (defaults to packaging
//       ../cbhello/cbhello.wasm as bin/cbhello)
import { spawn } from "node:child_process";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeNar, filesToNode } from "../../../js/linux/nar.js";
import { narHash } from "../../../js/linux/nix-substitute.js";
import { nixBase32Encode } from "../../../js/linux/nix-base32.js";
import { fingerprint } from "../../../js/linux/nix-signature.js";

const here = dirname(fileURLToPath(import.meta.url));

/** Pipe bytes through the system `xz -9` (only available node-side, not in-browser). */
export function xzCompress(bytes) {
  return new Promise((res, rej) => {
    const p = spawn("xz", ["-9", "-c"]);
    const chunks = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", rej);
    p.on("close", (code) =>
      code === 0 ? res(new Uint8Array(Buffer.concat(chunks))) : rej(new Error("xz exit " + code)),
    );
    p.stdin.write(Buffer.from(bytes));
    p.stdin.end();
  });
}

const b64 = (u8) => Buffer.from(u8).toString("base64");

/**
 * Produce a signed, xz-compressed binary cache on disk.
 * @param {Array<{ name:string, version:string, files:Record<string,Uint8Array>, executable?:(p:string)=>boolean }>} packages
 * @param {{ outDir:string, signingKey?:CryptoKeyPair, keyName?:string }} opts
 * @returns {Promise<{ trustedKey:string, paths:Array<{ storeDir:string, storePath:string, narinfoUrl:string }> }>}
 */
export async function produceCache(packages, opts) {
  const outDir = opts.outDir;
  const keyName = opts.keyName || "cb-cache-1";
  const kp =
    opts.signingKey || (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]));
  const pub = b64(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  const trustedKey = keyName + ":" + pub;

  await mkdir(resolve(outDir, "nar"), { recursive: true });
  await writeFile(resolve(outDir, "nix-cache-info"), "StoreDir: /nix/store\nWantMassQuery: 1\nPriority: 40\n");

  const paths = [];
  for (const pkg of packages) {
    const isExec = pkg.executable || ((p) => p.startsWith("bin/"));
    const nar = encodeNar(filesToNode(pkg.files, isExec));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", nar));
    const storeDir = nixBase32Encode(digest.subarray(0, 20)) + "-" + pkg.name + "-" + pkg.version;
    const storePath = "/nix/store/" + storeDir;
    const storeHashPart = storeDir.slice(0, 32);

    const xz = await xzCompress(nar);
    const narHashStr = await narHash(nar);
    const fileHashStr = await narHash(xz);
    const narinfoUrl = "nar/" + fileHashStr.replace("sha256:", "") + ".nar.xz";

    const fp = fingerprint({ storePath, narHash: narHashStr, narSize: nar.length, references: [] });
    const sig = new Uint8Array(
      await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, new TextEncoder().encode(fp)),
    );
    const narinfo =
      [
        "StorePath: " + storePath,
        "URL: " + narinfoUrl,
        "Compression: xz",
        "FileHash: " + fileHashStr,
        "FileSize: " + xz.length,
        "NarHash: " + narHashStr,
        "NarSize: " + nar.length,
        "References: ",
        "Sig: " + keyName + ":" + b64(sig),
      ].join("\n") + "\n";

    await writeFile(resolve(outDir, storeHashPart + ".narinfo"), narinfo);
    await writeFile(resolve(outDir, narinfoUrl), xz);
    paths.push({ storeDir, storePath, narinfoUrl });
  }
  return { trustedKey, paths };
}

// ── CLI ──────────────────────────────────────────────────────────────────────
if (import.meta.main) {
  const args = process.argv.slice(2);
  const outDir = args[0] || resolve(here, "served");
  const wasms = args.slice(1);
  const packages = [];
  if (wasms.length) {
    for (const w of wasms) {
      const name = basename(w).replace(/\.wasm$/, "");
      packages.push({ name, version: "1.0", files: { ["bin/" + name]: new Uint8Array(await readFile(w)) } });
    }
  } else {
    const prog = new Uint8Array(await readFile(resolve(here, "../cbhello/cbhello.wasm")));
    packages.push({ name: "cbhello", version: "1.0", files: { "bin/cbhello": prog } });
  }
  const { trustedKey, paths } = await produceCache(packages, { outDir });
  console.log("produced cache at", outDir);
  console.log("trusted key:", trustedKey);
  for (const p of paths) console.log("  ", p.storePath, "→", p.narinfoUrl);
}
