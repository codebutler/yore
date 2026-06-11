// @ts-nocheck
// Tests for the minimal Nix substituter (Phase E/N2). Headless (bun): pure
// logic against an in-memory binary cache — no kernel, no network.
import { test, expect, describe } from "bun:test";
import { encodeNar, filesToNode } from "./nar.js";
import {
  parseNarInfo,
  narHash,
  storeHash,
  substitutePath,
  substituteClosure,
} from "./nix-substitute.js";
import { fingerprint } from "./nix-signature.js";

const b = (s) => new TextEncoder().encode(s);
const str = (u8) => new TextDecoder().decode(u8);

// Build a cache package: encode files → NAR, compute its real NarHash, emit a
// matching narinfo. `dir` is the store basename (<32-char hash>-<name>).
async function makePkg(dir, files, refs = []) {
  const nar = encodeNar(filesToNode(files, (p) => p.startsWith("bin/")));
  const url = "nar/" + dir + ".nar";
  // Compression: none → the file IS the NAR, so File* == Nar*.
  const h = await narHash(nar);
  const info =
    [
      "StorePath: /nix/store/" + dir,
      "URL: " + url,
      "Compression: none",
      "FileHash: " + h,
      "FileSize: " + nar.length,
      "NarHash: " + h,
      "NarSize: " + nar.length,
      "References: " + refs.join(" "),
    ].join("\n") + "\n";
  return { hash: dir.slice(0, 32), dir, url, nar, info };
}

function makeCache(pkgs) {
  const byHash = new Map(pkgs.map((p) => [p.hash, p.info]));
  const byUrl = new Map(pkgs.map((p) => [p.url, p.nar]));
  return {
    info: byHash, // exposed so tests can tamper
    async narInfo(h) {
      return byHash.get(h) || null;
    },
    async fetchNar(url) {
      const n = byUrl.get(url);
      if (!n) throw new Error("cache 404: " + url);
      return n;
    },
  };
}

const HASH_A = "00000000000000000000000000000001";
const HASH_B = "00000000000000000000000000000002";

// Ed25519 signing helpers for the trusted-key tests.
async function makeKey(name) {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { name, kp, trusted: name + ":" + btoa(String.fromCharCode(...pub)) };
}
async function signPkg(pkg, key) {
  const info = parseNarInfo(pkg.info);
  const sig = new Uint8Array(
    await crypto.subtle.sign(
      { name: "Ed25519" },
      key.kp.privateKey,
      new TextEncoder().encode(fingerprint(info)),
    ),
  );
  const token = key.name + ":" + btoa(String.fromCharCode(...sig));
  return { ...pkg, info: pkg.info.trimEnd() + "\nSig: " + token + "\n" };
}

describe("nix-substitute", () => {
  test("narHash is sha256:<52 nixbase32 chars> and deterministic", async () => {
    const nar = encodeNar({ type: "regular", contents: b("hi") });
    const h = await narHash(nar);
    expect(h).toMatch(/^sha256:[0-9a-z]{52}$/);
    expect(h).not.toMatch(/[eotu]/);
    expect(await narHash(nar)).toBe(h);
  });

  test("storeHash extracts the 32-char hash from a path or basename", () => {
    expect(storeHash("/nix/store/" + HASH_A + "-cbhello-1.0")).toBe(HASH_A);
    expect(storeHash(HASH_A + "-cbhello-1.0")).toBe(HASH_A);
  });

  test("parseNarInfo reads the fields and splits References", () => {
    const info = parseNarInfo(
      "StorePath: /nix/store/" +
        HASH_A +
        "-foo\nURL: nar/x.nar\nCompression: none\nNarHash: sha256:abc\nNarSize: 42\nReferences: " +
        HASH_B +
        "-bar " +
        HASH_A +
        "-foo\nDeriver: " +
        HASH_A +
        "-foo.drv\n",
    );
    expect(info.storePath).toBe("/nix/store/" + HASH_A + "-foo");
    expect(info.url).toBe("nar/x.nar");
    expect(info.narSize).toBe(42);
    expect(info.references).toEqual([HASH_B + "-bar", HASH_A + "-foo"]);
  });

  test("substitutePath fetches, integrity-checks, and decodes a path", async () => {
    const pkg = await makePkg(HASH_A + "-cbhello-1.0", {
      "bin/cbhello": b("\0asm-PROG"),
      "share/x": b("X"),
    });
    const out = await substitutePath(HASH_A, makeCache([pkg]));
    expect(out.storePath).toBe("/nix/store/" + HASH_A + "-cbhello-1.0");
    expect(out.dir).toBe(HASH_A + "-cbhello-1.0");
    expect(str(out.files["bin/cbhello"])).toBe("\0asm-PROG");
    expect(str(out.files["share/x"])).toBe("X");
  });

  test("a tampered NAR is rejected (hash mismatch)", async () => {
    const pkg = await makePkg(HASH_A + "-foo", { "bin/foo": b("real") });
    const cache = makeCache([pkg]);
    // Rewrite the narinfo to claim a different (wrong) NarHash.
    cache.info.set(HASH_A, pkg.info.replace(/NarHash: .*/, "NarHash: sha256:" + "0".repeat(52)));
    await expect(substitutePath(HASH_A, cache)).rejects.toThrow(/NAR hash mismatch/);
  });

  test("a corrupt download is rejected before decompression (FileHash mismatch)", async () => {
    const pkg = await makePkg(HASH_A + "-foo", { "bin/foo": b("real") });
    const cache = makeCache([pkg]);
    cache.info.set(HASH_A, pkg.info.replace(/FileHash: .*/, "FileHash: sha256:" + "1".repeat(52)));
    await expect(substitutePath(HASH_A, cache)).rejects.toThrow(/FileHash mismatch/);
  });

  test("a wrong-size download is rejected (FileSize mismatch)", async () => {
    const pkg = await makePkg(HASH_A + "-foo", { "bin/foo": b("real") });
    const cache = makeCache([pkg]);
    cache.info.set(HASH_A, pkg.info.replace(/FileSize: .*/, "FileSize: 999999"));
    await expect(substitutePath(HASH_A, cache)).rejects.toThrow(/FileSize mismatch/);
  });

  test("unsupported compression with no injected decompressor is an explicit error", async () => {
    const pkg = await makePkg(HASH_A + "-foo", { "bin/foo": b("x") });
    const cache = makeCache([pkg]);
    // Claim xz but provide no decompressor (and clear FileHash so we reach the
    // compression step rather than tripping the FileHash check on the raw NAR).
    cache.info.set(
      HASH_A,
      pkg.info.replace("Compression: none", "Compression: xz").replace(/FileHash: .*\n/, ""),
    );
    await expect(substitutePath(HASH_A, cache)).rejects.toThrow(/unsupported NAR compression/);
  });

  test("an injected decompressor realizes a compressed path (dual-hash integrity)", async () => {
    // Stand-in "compression": byte-reverse. Proves FileHash is checked over the
    // compressed download, the injected decoder runs, and NarHash is checked
    // over the decompressed NAR — without needing a real codec in a unit test.
    const reverse = (u8) => {
      const r = new Uint8Array(u8.length);
      for (let i = 0; i < u8.length; i++) r[i] = u8[u8.length - 1 - i];
      return r;
    };
    const nar = encodeNar(filesToNode({ "bin/z": b("ZPROG") }, (p) => p.startsWith("bin/")));
    const file = reverse(nar); // the "compressed" download
    const dir = HASH_A + "-z-1.0";
    const info =
      [
        "StorePath: /nix/store/" + dir,
        "URL: nar/" + dir + ".nar.rot",
        "Compression: rot",
        "FileHash: " + (await narHash(file)),
        "FileSize: " + file.length,
        "NarHash: " + (await narHash(nar)),
        "NarSize: " + nar.length,
        "References: ",
      ].join("\n") + "\n";
    const cache = {
      async narInfo(h) {
        return h === HASH_A ? info : null;
      },
      async fetchNar() {
        return file;
      },
    };
    const out = await substitutePath(HASH_A, cache, {
      decompressors: { rot: async (x) => reverse(x) },
    });
    expect(out.dir).toBe(dir);
    expect(str(out.files["bin/z"])).toBe("ZPROG");
  });

  test("a path missing from the cache throws", async () => {
    await expect(substitutePath(HASH_A, makeCache([]))).rejects.toThrow(/not in the cache/);
  });

  test("substituteClosure realizes the whole closure, deduped", async () => {
    // A (the root) references B; both must come back, once each.
    const libB = await makePkg(HASH_B + "-libb-1.0", { "lib/libb.so": b("LIB") });
    const appA = await makePkg(
      HASH_A + "-appa-1.0",
      { "bin/appa": b("\0asm-APP") },
      [HASH_B + "-libb-1.0", HASH_A + "-appa-1.0"], // self-ref + dep, like real narinfos
    );
    const closure = await substituteClosure(
      "/nix/store/" + HASH_A + "-appa-1.0",
      makeCache([appA, libB]),
    );
    const dirs = closure.map((e) => e.dir).sort();
    expect(dirs).toEqual([HASH_A + "-appa-1.0", HASH_B + "-libb-1.0"]);
    const appEntry = closure.find((e) => e.dir.includes("appa"));
    expect(str(appEntry.files["bin/appa"])).toBe("\0asm-APP");
  });

  test("a trusted signature lets substitution proceed", async () => {
    const key = await makeKey("cb-cache-1");
    const pkg = await signPkg(
      await makePkg(HASH_A + "-cbhello-1.0", { "bin/cbhello": b("\0asm-PROG") }),
      key,
    );
    const out = await substitutePath(HASH_A, makeCache([pkg]), { trustedKeys: [key.trusted] });
    expect(str(out.files["bin/cbhello"])).toBe("\0asm-PROG");
  });

  test("an unsigned path is rejected when trustedKeys are pinned", async () => {
    const pkg = await makePkg(HASH_A + "-foo", { "bin/foo": b("x") }); // no Sig
    const key = await makeKey("cb-cache-1");
    await expect(
      substitutePath(HASH_A, makeCache([pkg]), { trustedKeys: [key.trusted] }),
    ).rejects.toThrow(/no trusted signature/);
  });

  test("a path signed by an untrusted key is rejected", async () => {
    const signer = await makeKey("cb-cache-1");
    const pinned = await makeKey("cb-cache-1"); // same name, different key
    const pkg = await signPkg(await makePkg(HASH_A + "-foo", { "bin/foo": b("x") }), signer);
    await expect(
      substitutePath(HASH_A, makeCache([pkg]), { trustedKeys: [pinned.trusted] }),
    ).rejects.toThrow(/no trusted signature/);
  });

  test("without trustedKeys, signatures aren't required (back-compat)", async () => {
    const pkg = await makePkg(HASH_A + "-foo", { "bin/foo": b("x") }); // unsigned
    const out = await substitutePath(HASH_A, makeCache([pkg])); // no trustedKeys
    expect(out.dir).toBe(HASH_A + "-foo");
  });
});
