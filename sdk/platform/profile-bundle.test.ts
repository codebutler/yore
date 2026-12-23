import { expect, test } from "bun:test";
import { promiseFrom } from "../std/promise.ts";
import {
  PROFILE_BUNDLE_SECTIONS,
  classifyBrowserProfileOwner,
  exportProfileBundle,
  inspectBrowserProfileOwners,
  parseProfileBundle,
  validateBrowserHostMountInventory,
  type ProfileBundleHeader,
  type ProfileBundleSection,
} from "./profile-bundle.ts";

async function collect(stream: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for await (const chunk of stream) parts.push(chunk);
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function asChunks(bytes: Uint8Array, size = 1024): AsyncIterable<Uint8Array> {
  // oxlint-disable-next-line typescript/require-await -- Async iterable test helper.
  return (async function* () {
    for (let offset = 0; offset < bytes.byteLength; offset += size)
      yield bytes.subarray(offset, offset + size);
  })();
}

async function sampleHeader(
  homeBackend: "opfs" | "indexeddb" = "opfs",
): Promise<ProfileBundleHeader> {
  const inventory = await inspectBrowserProfileOwners({
    indexedDB: {
      databases: () =>
        promiseFrom(() => [
          { name: homeBackend === "opfs" ? "yore-files" : "yore-vfs" },
          { name: "yore-identity" },
          { name: "yore-host-mounts" },
        ]),
    },
    caches: { keys: () => promiseFrom(() => ["webllm/model", "linux-debian-2026"]) },
    localStorage: { length: 2 },
  });
  return {
    bundleId: "bundle-test-1",
    exportedAt: 1_700_000_000_000,
    homeBackend,
    origin: "https://yore.example",
    inventory,
    hostMounts: {
      schema: 1,
      owner: "yore-host-mounts",
      grants: [{ key: "grant-1", name: "Documents" }],
    },
  };
}

function samplePayloads(): Record<ProfileBundleSection, Uint8Array> {
  const large = new Uint8Array(300_000);
  for (let i = 0; i < large.length; i++) large[i] = i & 0xff;
  return {
    storage: new TextEncoder().encode('{"schema":1}'),
    "user-fs": large,
    identity: new TextEncoder().encode('{"cipher":"AES-256-GCM"}'),
    "linux-disk": new Uint8Array(0),
    "local-media": new Uint8Array([1, 2, 3, 4]),
    "ndk-cache": new TextEncoder().encode('["end"]\n'),
  };
}

test("classifies OPFS yore-files, IndexedDB yore-vfs, redownloadable caches, and unknown owners", () => {
  expect(classifyBrowserProfileOwner("indexeddb", "yore-files")).toBe("section-available");
  expect(classifyBrowserProfileOwner("indexeddb", "yore-vfs")).toBe("section-available");
  expect(classifyBrowserProfileOwner("indexeddb", "yore-host-mounts")).toBe(
    "reauthorization-required",
  );
  expect(classifyBrowserProfileOwner("indexeddb", "yore-linux-disk-mmu")).toBe("transfer-required");
  expect(classifyBrowserProfileOwner("indexeddb", "yore-ndk-cache")).toBe("transfer-required");
  expect(classifyBrowserProfileOwner("cache", "yore-media-local-v1")).toBe("transfer-required");
  expect(classifyBrowserProfileOwner("cache", "webllm/model")).toBe("redownloadable-cache");
  expect(classifyBrowserProfileOwner("cache", "webllm/wasm")).toBe("redownloadable-cache");
  expect(classifyBrowserProfileOwner("cache", "webllm/config")).toBe("redownloadable-cache");
  expect(classifyBrowserProfileOwner("cache", "linux-debian-20260401")).toBe(
    "redownloadable-cache",
  );
  expect(classifyBrowserProfileOwner("indexeddb", "mystery-db")).toBe("unknown");
  expect(classifyBrowserProfileOwner("cache", "mystery-cache")).toBe("unknown");
});

test("streaming profile bundle round-trips multi-chunk binary sections and OPFS/IndexedDB metadata", async () => {
  const header = await sampleHeader("opfs");
  const payloads = samplePayloads();
  const sectionOrder: string[] = [];
  const bundle = await collect(
    exportProfileBundle(
      header,
      Object.fromEntries(
        PROFILE_BUNDLE_SECTIONS.map((section) => [
          section,
          () => asChunks(payloads[section], 17_000),
        ]),
      ) as Record<ProfileBundleSection, () => AsyncIterable<Uint8Array>>,
      {
        onSection(section, phase) {
          sectionOrder.push(`${section}:${phase}`);
        },
      },
    ),
  );
  expect(sectionOrder[0]).toBe("storage:start");
  expect(sectionOrder.at(-1)).toBe("ndk-cache:end");

  const extracted = new Map<ProfileBundleSection, Uint8Array[]>();
  let parsedHeader: ProfileBundleHeader | null = null;
  let ended = false;
  for await (const event of parseProfileBundle(asChunks(bundle, 777))) {
    if (event.kind === "head") parsedHeader = event.header;
    else if (event.kind === "section-start") extracted.set(event.section, []);
    else if (event.kind === "section-chunk") extracted.get(event.section)?.push(event.bytes);
    else if (event.kind === "end") {
      ended = true;
      expect(event.bundleId).toBe("bundle-test-1");
      expect(event.sections["user-fs"].bytes).toBe(300_000);
      expect(event.sections["linux-disk"].bytes).toBe(0);
      expect(event.signature).toBeNull();
    }
  }
  expect(ended).toBe(true);
  expect(parsedHeader).toEqual(header);
  for (const section of PROFILE_BUNDLE_SECTIONS) {
    const chunks = extracted.get(section) ?? [];
    const combined = await collect(
      // oxlint-disable-next-line typescript/require-await -- In-memory chunk iterable.
      (async function* () {
        for (const chunk of chunks) yield chunk;
      })(),
    );
    expect(combined).toEqual(payloads[section]);
  }
});

test("aborts before footer when verifyBeforeEnd rejects concurrent mutation", async () => {
  const header = await sampleHeader("indexeddb");
  const payloads = samplePayloads();
  const stream = exportProfileBundle(
    header,
    Object.fromEntries(
      PROFILE_BUNDLE_SECTIONS.map((section) => [section, () => asChunks(payloads[section])]),
    ) as Record<ProfileBundleSection, () => AsyncIterable<Uint8Array>>,
    {
      verifyBeforeEnd: () => Promise.reject(new Error("Profile mutated mid-export")),
    },
  );
  const partial: Uint8Array[] = [];
  let caught: Error | null = null;
  try {
    for await (const chunk of stream) partial.push(chunk);
  } catch (error) {
    caught = error as Error;
  }
  expect(caught?.message).toContain("Profile mutated mid-export");
  const partialBytes = await collect(
    // oxlint-disable-next-line typescript/require-await -- In-memory chunk iterable.
    (async function* () {
      for (const chunk of partial) yield chunk;
    })(),
  );
  let parseError: unknown = null;
  try {
    for await (const _ of parseProfileBundle(asChunks(partialBytes))) {
      // consume
    }
  } catch (error) {
    parseError = error;
  }
  expect(parseError).toBeInstanceOf(TypeError);
  expect((parseError as Error).message).toContain("truncated or incomplete");
});

async function expectRejects(promise: Promise<unknown>, match?: string): Promise<void> {
  let caught: unknown = null;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Error);
  if (match) expect((caught as Error).message).toContain(match);
}

test("rejects truncated, corrupted, tampered, and trailing-data bundles", async () => {
  const header = await sampleHeader("opfs");
  const payloads = samplePayloads();
  const bundle = await collect(
    exportProfileBundle(
      header,
      Object.fromEntries(
        PROFILE_BUNDLE_SECTIONS.map((section) => [section, () => asChunks(payloads[section])]),
      ) as Record<ProfileBundleSection, () => AsyncIterable<Uint8Array>>,
    ),
  );

  const consume = async (bytes: Uint8Array) => {
    for await (const _ of parseProfileBundle(asChunks(bytes))) {
      // consume
    }
  };

  // Truncated halfway
  await expectRejects(consume(bundle.subarray(0, Math.floor(bundle.length / 2))));

  // Trailing garbage after bundle-end
  const trailing = new Uint8Array(bundle.length + 10);
  trailing.set(bundle);
  trailing.set(new TextEncoder().encode('["extra"]\n'), bundle.length);
  await expectRejects(consume(trailing), "trailing data");

  // Tampered chunk byte
  const text = new TextDecoder().decode(bundle);
  const tampered = text.replace('"storage",0,"', '"storage",0,"A');
  await expectRejects(consume(new TextEncoder().encode(tampered)));

  // Tampered bundleId in footer
  const badId = text.replace('"bundle-end","bundle-test-1"', '"bundle-end","other-id"');
  await expectRejects(consume(new TextEncoder().encode(badId)), "integrity hash or id");
});

test("validates host mount inventory and rejects duplicates", () => {
  expect(
    validateBrowserHostMountInventory({
      schema: 1,
      owner: "yore-host-mounts",
      grants: [{ key: "a", name: "Docs" }],
    }).grants,
  ).toEqual([{ key: "a", name: "Docs" }]);
  expect(() =>
    validateBrowserHostMountInventory({
      schema: 1,
      owner: "yore-host-mounts",
      grants: [
        { key: "a", name: "Docs" },
        { key: "a", name: "Duplicate" },
      ],
    }),
  ).toThrow("Duplicate");
});
