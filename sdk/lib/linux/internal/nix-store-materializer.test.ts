import { describe, expect, test } from "bun:test";
import {
  createMemoryByteTree,
  createMemoryMetaStore,
} from "../../../system/files/internal/backends/memory-tree-store.ts";
import { createLinuxRootFs } from "./linux-root-fs.ts";
import {
  NixStoreIntegrityError,
  computeNixSha256,
  createNixStoreMaterializer,
  encodeNar,
  indexNar,
  narInfoFingerprint,
  nixBase32Decode,
  nixBase32Encode,
  parseNar,
  parseNarInfo,
  parseNixSha256,
  sha256Bytes,
  verifyNarInfoSignature,
  type NarNode,
} from "./nix-store-materializer.ts";
import { P9_DOTL_O } from "./ninep-protocol.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i] ?? 0);
  return btoa(s);
}

async function gzipBytes(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function buildSignedCacheEntry(opts: {
  entryName: string;
  node: NarNode;
  compression?: "none" | "gzip" | "zstd";
  references?: string[];
  signKey?: { name: string; privateKey: CryptoKey };
}) {
  const narBytes = encodeNar(opts.node);
  const narHash = await computeNixSha256(narBytes);
  const compression = opts.compression ?? "none";
  const wireBytes =
    compression === "gzip"
      ? await gzipBytes(narBytes)
      : compression === "zstd"
        ? new Uint8Array(Bun.zstdCompressSync(narBytes))
        : narBytes;
  const fileHash = await computeNixSha256(wireBytes);
  const digest = opts.entryName.slice(0, 32);
  const storePath = `/nix/store/${opts.entryName}`;
  const ext = compression === "gzip" ? ".gz" : compression === "zstd" ? ".zst" : "";
  const url = `nar/${digest}.nar${ext}`;
  const references = opts.references ?? [];

  const lines = [
    `StorePath: ${storePath}`,
    `URL: ${url}`,
    `Compression: ${compression}`,
    `FileHash: ${fileHash}`,
    `FileSize: ${String(wireBytes.byteLength)}`,
    `NarHash: ${narHash}`,
    `NarSize: ${String(narBytes.byteLength)}`,
  ];
  if (references.length > 0) lines.push(`References: ${references.join(" ")}`);

  if (opts.signKey) {
    const partialInfo = parseNarInfo(lines.join("\n"));
    const fp = enc.encode(narInfoFingerprint(partialInfo));
    const sigBuf = await crypto.subtle.sign("Ed25519", opts.signKey.privateKey, fp);
    lines.push(`Sig: ${opts.signKey.name}:${toBase64(new Uint8Array(sigBuf))}`);
  }

  return {
    digest,
    url,
    narBytes,
    wireBytes,
    narHash,
    fileHash,
    narInfoText: lines.join("\n") + "\n",
  };
}

describe("Nix hash, narinfo, and NAR codecs", () => {
  test("computes exact official Nix base32 SHA-256 vector and round-trips", async () => {
    const emptyHash = await computeNixSha256(new Uint8Array(0));
    expect(emptyHash).toBe("sha256:0mdqa9w1p6cmli6976v4wi0sw9r4p5prkj7lzfd1877wk11c9c73");

    const raw = await sha256Bytes(enc.encode("hello-nix"));
    const b32 = nixBase32Encode(raw);
    expect(b32).toHaveLength(52);
    expect(nixBase32Decode(b32)).toEqual(raw);

    // parseNixSha256 accepts nix-base32, hex, and SRI formats
    const hex = Array.from(raw, (b) => b.toString(16).padStart(2, "0")).join("");
    const sri = `sha256-${toBase64(raw)}`;
    expect(parseNixSha256(`sha256:${b32}`)).toEqual(raw);
    expect(parseNixSha256(`sha256:${hex}`)).toEqual(raw);
    expect(parseNixSha256(sri)).toEqual(raw);
  });

  test("round-trips NAR archives with regular/executable files, symlinks, nested dirs, and range offsets", () => {
    const tree: NarNode = {
      kind: "directory",
      entries: [
        {
          name: "bin",
          node: {
            kind: "directory",
            entries: [
              {
                name: "hello",
                node: {
                  kind: "regular",
                  executable: true,
                  contents: new Uint8Array(enc.encode("#!/bin/sh\necho hi\n")),
                  offset: 0,
                  size: 18,
                },
              },
              {
                name: "hi",
                node: { kind: "symlink", target: "hello" },
              },
            ],
          },
        },
        {
          name: "README",
          node: {
            kind: "regular",
            executable: false,
            contents: new Uint8Array(enc.encode("readme text")),
            offset: 0,
            size: 11,
          },
        },
      ],
    };

    const bytes = encodeNar(tree);
    const parsed = parseNar(bytes);
    expect(parsed.kind).toBe("directory");
    if (parsed.kind !== "directory") throw new Error("expected dir");
    // NAR entries are sorted lexicographically ("README" before "bin")
    expect(parsed.entries.map((e) => e.name)).toEqual(["README", "bin"]);

    const index = indexNar(bytes, "/abc-hello-1.0");
    expect(index["/abc-hello-1.0"]?.type).toBe("dir");
    expect(index["/abc-hello-1.0/bin/hi"]).toEqual({ type: "symlink", target: "hello" });
    const helloEntry = index["/abc-hello-1.0/bin/hello"];
    expect(helloEntry?.type).toBe("file");
    expect(helloEntry?.mode).toBe(0o555);
    if (!helloEntry || helloEntry.start === undefined || helloEntry.size === undefined) {
      throw new Error("expected indexed hello file entry");
    }
    expect(dec.decode(bytes.subarray(helloEntry.start, helloEntry.start + helloEntry.size))).toBe(
      "#!/bin/sh\necho hi\n",
    );
  });

  test("rejects malformed NARs (truncated, non-zero padding, trailing bytes, unsafe entry names)", () => {
    const valid = encodeNar({
      kind: "regular",
      executable: false,
      contents: new Uint8Array(enc.encode("abc")),
      offset: 0,
      size: 3,
    });
    expect(() => parseNar(valid.subarray(0, valid.byteLength - 4))).toThrow(NixStoreIntegrityError);

    const trailing = new Uint8Array(valid.byteLength + 8);
    trailing.set(valid);
    expect(() => parseNar(trailing)).toThrow(NixStoreIntegrityError);

    const badPad = new Uint8Array(valid);
    // "abc" is 3 bytes followed by 5 padding bytes right before the closing ")"
    const abcPos = dec.decode(badPad).indexOf("abc");
    badPad[abcPos + 4] = 0x42;
    expect(() => parseNar(badPad)).toThrow(NixStoreIntegrityError);

    const unsafeName = encodeNar({
      kind: "directory",
      entries: [
        {
          name: "../escape",
          node: {
            kind: "regular",
            executable: false,
            contents: new Uint8Array(0),
            offset: 0,
            size: 0,
          },
        },
      ],
    });
    expect(() => parseNar(unsafeName)).toThrow(NixStoreIntegrityError);
  });

  test("verifies real Web Crypto Ed25519 narinfo signatures and rejects tampered entries", async () => {
    const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
    const trustedKey = `yore-cache-1:${toBase64(rawPub)}`;

    const entryName = "0123456789abcdfghijklmnpqrsvwxyz-signed-1.0";
    const built = await buildSignedCacheEntry({
      entryName,
      node: {
        kind: "regular",
        executable: true,
        contents: new Uint8Array(enc.encode("signed-binary")),
        offset: 0,
        size: 13,
      },
      signKey: { name: "yore-cache-1", privateKey: keyPair.privateKey },
    });

    const parsed = parseNarInfo(built.narInfoText);
    expect(await verifyNarInfoSignature(parsed, [trustedKey])).toBe(true);
    expect(await verifyNarInfoSignature(parsed, [`other-key-1:${toBase64(rawPub)}`])).toBe(false);

    // Tamper NarSize → signature must fail
    const tampered = { ...parsed, narSize: parsed.narSize + 1 };
    expect(await verifyNarInfoSignature(tampered, [trustedKey])).toBe(false);
  });
});

describe("Lazy /nix/store NAR materializer", () => {
  const DRV_A = "cwn3i5s0ad1p1rn9ydg1wd3ql0rm2lri-hello-2.12.1";
  const DRV_B = "ic0fd07z8wg57idmw7q7iy7dc7md6x72-corrupt-1.0";
  const DRV_MISSING = "vrynwxc21yv9x77knpscy9fn66sx8f5x-missing-1.0";

  test("materializes gzip NAR on first lookup, serves subsequent lookups and reloads from OPFS without refetch", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const fs = createLinuxRootFs({ tree, meta });
    await fs.init();

    const keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
    const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", keyPair.publicKey));
    const trustedKey = `cache.test-1:${toBase64(rawPub)}`;

    const built = await buildSignedCacheEntry({
      entryName: DRV_A,
      compression: "gzip",
      signKey: { name: "cache.test-1", privateKey: keyPair.privateKey },
      node: {
        kind: "directory",
        entries: [
          {
            name: "bin",
            node: {
              kind: "directory",
              entries: [
                {
                  name: "hello",
                  node: {
                    kind: "regular",
                    executable: true,
                    contents: new Uint8Array(enc.encode("ELF-HELLO")),
                    offset: 0,
                    size: 9,
                  },
                },
                { name: "hello-link", node: { kind: "symlink", target: "hello" } },
              ],
            },
          },
          {
            name: "share.txt",
            node: {
              kind: "regular",
              executable: false,
              contents: new Uint8Array(enc.encode("docs")),
              offset: 0,
              size: 4,
            },
          },
        ],
      },
    });

    let fetches = 0;
    const fetchImpl = ((input: string | URL | Request) => {
      fetches += 1;
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/${built.digest}.narinfo`)) {
        return Promise.resolve(new Response(built.narInfoText, { status: 200 }));
      }
      if (url.endsWith(`/${built.url}`)) {
        return Promise.resolve(new Response(built.wireBytes, { status: 200 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const materializer = createNixStoreMaterializer({
      fs,
      config: {
        cacheBaseUrl: "https://cache.test",
        storeSubPath: "/nix/store",
        trustedPublicKeys: [trustedKey],
      },
      fetchImpl,
    });

    // First lookup materializes from cache
    const stat1 = await materializer.ensureMaterialized(DRV_A);
    expect(stat1).not.toBeNull();
    if (!stat1) throw new Error("expected materialized stat");
    expect(stat1.kind).toBe("directory");
    expect(fetches).toBe(2); // narinfo + nar
    expect(materializer.metrics().materialized).toBe(1);
    expect(materializer.metrics().hits).toBe(0);

    // Verify extracted file permissions, content, and symlink
    const binDir = await fs.lookup(stat1.inodeId, "bin");
    expect(binDir?.kind).toBe("directory");
    if (!binDir) throw new Error("expected bin dir");
    const hello = await fs.lookup(binDir.inodeId, "hello");
    if (!hello) throw new Error("expected hello binary");
    expect(hello.mode & 0o777).toBe(0o555);
    const handle = await fs.open(hello.inodeId, P9_DOTL_O.RDONLY);
    expect(dec.decode(await fs.read(handle, 0, 64))).toBe("ELF-HELLO");
    await fs.close(handle);

    const link = await fs.lookup(binDir.inodeId, "hello-link");
    expect(link?.kind).toBe("symlink");
    if (!link) throw new Error("expected hello-link symlink");
    expect(await fs.readlink(link.inodeId)).toBe("hello");

    const share = await fs.lookup(stat1.inodeId, "share.txt");
    if (!share) throw new Error("expected share.txt");
    expect(share.mode & 0o777).toBe(0o444);

    // Second lookup is an instant cache hit (0 fetches)
    const stat2 = await materializer.ensureMaterialized(DRV_A);
    expect(stat2?.inodeId).toBe(stat1.inodeId);
    expect(fetches).toBe(2);
    expect(materializer.metrics().hits).toBe(1);

    // Simulate reload: fresh LinuxRootFs over same OPFS tree+meta still hits locally (0 fetches)
    await fs.dispose();
    const fsReloaded = createLinuxRootFs({ tree, meta });
    await fsReloaded.init();
    const matReloaded = createNixStoreMaterializer({
      fs: fsReloaded,
      config: {
        cacheBaseUrl: "https://cache.test",
        storeSubPath: "/nix/store",
        trustedPublicKeys: [trustedKey],
      },
      fetchImpl,
    });
    const stat3 = await matReloaded.ensureMaterialized(DRV_A);
    expect(stat3).not.toBeNull();
    expect(fetches).toBe(2);
    expect(matReloaded.metrics().hits).toBe(1);
    await fsReloaded.dispose();
  });

  test("coalesces concurrent first-reads of the same store path into a single fetch", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const fs = createLinuxRootFs({ tree, meta });
    await fs.init();

    const built = await buildSignedCacheEntry({
      entryName: DRV_A,
      node: {
        kind: "regular",
        executable: false,
        contents: new Uint8Array(enc.encode("coalesced-payload")),
        offset: 0,
        size: 17,
      },
    });

    let narInfoFetches = 0;
    let narFetches = 0;
    let releaseNar!: () => void;
    const narGate = new Promise<void>((resolve) => {
      releaseNar = resolve;
    });

    const fetchImpl = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(".narinfo")) {
        narInfoFetches += 1;
        return new Response(built.narInfoText, { status: 200 });
      }
      narFetches += 1;
      await narGate;
      return new Response(built.wireBytes, { status: 200 });
    }) as typeof fetch;

    const materializer = createNixStoreMaterializer({
      fs,
      config: { cacheBaseUrl: "https://cache.test" },
      fetchImpl,
    });

    const calls = Array.from({ length: 8 }, () => materializer.ensureMaterialized(DRV_A));
    await Bun.sleep(10);
    releaseNar();
    const results = await Promise.all(calls);

    expect(narInfoFetches).toBe(1);
    expect(narFetches).toBe(1);
    const firstId = results[0]?.inodeId;
    expect(firstId).toBeDefined();
    for (const r of results) {
      expect(r?.inodeId).toBe(firstId);
    }
    const m = materializer.metrics();
    expect(m.materialized).toBe(1);
    expect(m.coalesced).toBe(7);
    await fs.dispose();
  });

  test("caches 404 misses until invalidate() and retries transient 503 fetch errors", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const fs = createLinuxRootFs({ tree, meta });
    await fs.init();

    const built = await buildSignedCacheEntry({
      entryName: DRV_A,
      node: {
        kind: "regular",
        executable: false,
        contents: new Uint8Array(enc.encode("after-retry")),
        offset: 0,
        size: 11,
      },
    });

    let missingCalls = 0;
    let transientCalls = 0;
    const fetchImpl = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(DRV_MISSING.slice(0, 32))) {
        missingCalls += 1;
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      if (url.endsWith(".narinfo")) {
        transientCalls += 1;
        if (transientCalls === 1)
          return Promise.resolve(new Response("unavailable", { status: 503 }));
        return Promise.resolve(new Response(built.narInfoText, { status: 200 }));
      }
      return Promise.resolve(new Response(built.wireBytes, { status: 200 }));
    }) as typeof fetch;

    const materializer = createNixStoreMaterializer({
      fs,
      config: { cacheBaseUrl: "https://cache.test" },
      fetchImpl,
    });

    // 404 miss is negatively cached
    expect(await materializer.ensureMaterialized(DRV_MISSING)).toBeNull();
    expect(await materializer.ensureMaterialized(DRV_MISSING)).toBeNull();
    expect(missingCalls).toBe(1);
    expect(materializer.metrics().misses).toBe(2);

    // invalidate() clears negative cache
    materializer.invalidate(DRV_MISSING);
    expect(await materializer.ensureMaterialized(DRV_MISSING)).toBeNull();
    expect(missingCalls).toBe(2);

    // 503 throws EIO and is NOT negatively cached, so retry succeeds
    const transientErr = await materializer.ensureMaterialized(DRV_A).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(transientErr)).toMatch(/HTTP 503/);
    expect(materializer.metrics().fetchErrors).toBe(1);
    const recovered = await materializer.ensureMaterialized(DRV_A);
    expect(recovered).not.toBeNull();
    await fs.dispose();
  });

  test("rejects corrupt NAR hash, tampered signature, and StorePath mismatch without leaving partial files", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const fs = createLinuxRootFs({ tree, meta });
    await fs.init();

    const built = await buildSignedCacheEntry({
      entryName: DRV_B,
      node: {
        kind: "regular",
        executable: false,
        contents: new Uint8Array(enc.encode("good-content")),
        offset: 0,
        size: 12,
      },
    });

    // Corrupt a byte inside the NAR payload while keeping original narinfo hashes
    const corruptedWire = new Uint8Array(built.wireBytes);
    corruptedWire[corruptedWire.byteLength - 10] =
      (corruptedWire[corruptedWire.byteLength - 10] ?? 0) ^ 0xff;

    const fetchCorrupt = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(".narinfo")) {
        return Promise.resolve(new Response(built.narInfoText, { status: 200 }));
      }
      return Promise.resolve(new Response(corruptedWire, { status: 200 }));
    }) as typeof fetch;

    const mat = createNixStoreMaterializer({
      fs,
      config: { cacheBaseUrl: "https://cache.test" },
      fetchImpl: fetchCorrupt,
    });

    const corruptErr = await mat.ensureMaterialized(DRV_B).then(
      () => null,
      (error: unknown) => error,
    );
    expect(corruptErr).toBeInstanceOf(NixStoreIntegrityError);
    expect(mat.metrics().integrityFailures).toBe(1);
    expect(mat.metrics().materialized).toBe(0);

    // Store directory must have zero leftover partial or staging entries
    const storeId = await mat.ensureStoreDir();
    const entries = await fs.readdir(storeId);
    expect(entries.map((e) => e.name).filter((n) => n !== "." && n !== "..")).toEqual([]);

    // StorePath spoofing must also fail
    const spoofedNarInfo = built.narInfoText.replace(DRV_B, DRV_A);
    const matSpoof = createNixStoreMaterializer({
      fs,
      config: { cacheBaseUrl: "https://cache.test" },
      fetchImpl: (() =>
        Promise.resolve(new Response(spoofedNarInfo, { status: 200 }))) as typeof fetch,
    });
    const spoofErr = await matSpoof.ensureMaterialized(DRV_B).then(
      () => null,
      (error: unknown) => error,
    );
    expect(String(spoofErr)).toMatch(/StorePath mismatch/);
    expect(matSpoof.metrics().integrityFailures).toBe(1);

    await fs.dispose();
  });

  test("materializes zstd-compressed NARs (Cachix format) via built-in defaultDecompress", async () => {
    const tree = createMemoryByteTree();
    const meta = createMemoryMetaStore();
    const fs = createLinuxRootFs({ tree, meta });
    await fs.init();

    const built = await buildSignedCacheEntry({
      entryName: DRV_A,
      compression: "zstd",
      node: {
        kind: "directory",
        entries: [
          {
            name: "init",
            node: {
              kind: "regular",
              executable: true,
              contents: new Uint8Array(enc.encode("#!/bin/sh\necho zstd-ok\n")),
              offset: 0,
              size: 23,
            },
          },
        ],
      },
    });

    const fetchImpl = ((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith(`/${built.digest}.narinfo`)) {
        return Promise.resolve(new Response(built.narInfoText, { status: 200 }));
      }
      if (url.endsWith(`/${built.url}`)) {
        return Promise.resolve(new Response(built.wireBytes, { status: 200 }));
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    }) as typeof fetch;

    const materializer = createNixStoreMaterializer({
      fs,
      config: {
        cacheBaseUrl: "https://cache.test",
        storeSubPath: "/nix/store/wasm32-linux",
      },
      fetchImpl,
    });

    const stat = await materializer.ensureMaterialized(DRV_A);
    expect(stat).not.toBeNull();
    if (!stat) throw new Error("expected zstd-materialized stat");
    const initFile = await fs.lookup(stat.inodeId, "init");
    expect(initFile?.kind).toBe("file");
    if (!initFile) throw new Error("expected init file");
    const handle = await fs.open(initFile.inodeId, P9_DOTL_O.RDONLY);
    expect(dec.decode(await fs.read(handle, 0, 64))).toBe("#!/bin/sh\necho zstd-ok\n");
    await fs.close(handle);
    expect(materializer.metrics().materialized).toBe(1);
    expect(materializer.metrics().integrityFailures).toBe(0);

    await fs.dispose();
  });
});
