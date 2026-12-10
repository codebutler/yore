import { test, expect } from "bun:test";
import {
  resolveDebianImage,
  DebianImageUnavailableError,
  allowsImageOriginOverride,
} from "./linux-debian-channel.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";
const image = { url: "/packages/linux-debian/1/d", bytes: 512, sha256: "a".repeat(64) };
function get(abi = 4, status = 200) {
  return resolveDebianImage((url) => {
    expect(url).toEndWith("/packages/linux-debian/latest.json");
    return Promise.resolve(Response.json({ version: "1", abi, image }, { status }));
  });
}
test("resolves latest.json", async () => {
  expect(await get()).toEqual({
    ...image,
    version: "1",
    abi: 4,
    url: "https://yore.computer" + image.url,
  });
});
async function failure(work: Promise<unknown>) {
  const error = await work.catch((e: unknown) => e);
  if (!(error instanceof DebianImageUnavailableError)) throw new Error("expected unavailable");
  return error;
}
test("ABI mismatch is an unavailable image", async () => {
  const error = await failure(get(5));
  expect(error.reason).toBe("abi");
  expect(error.message).toBe("Debian image needs engine ABI 5, this build has 4");
});
test("404 pointer is an unpublished image", async () => {
  expect((await failure(get(4, 404))).reason).toBe("unpublished");
});
test("an unreachable pointer with nothing cached is an unavailable image", async () => {
  const unbind = bindTestStorage(new Map());
  try {
    for (const reply of [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(new Response("down", { status: 503 })),
      () => Promise.resolve(new Response("<html>", { status: 200 })),
      () => Promise.resolve(Response.json({ version: "", abi: 4 })),
      () =>
        Promise.resolve(
          Response.json({
            version: "1",
            abi: 4,
            image: { url: "/x", bytes: -1, sha256: "a".repeat(64) },
          }),
        ),
    ])
      expect((await failure(resolveDebianImage(reply))).reason).toBe("unreachable");
  } finally {
    unbind();
  }
});
test("any failure but a 404 falls back to the cached pointer", async () => {
  const local = new Map<string, string>();
  const unbind = bindTestStorage(local);
  try {
    await get();
    for (const reply of [
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => Promise.resolve(new Response("down", { status: 503 })),
      () => Promise.resolve(new Response("<html>", { status: 200 })),
      () => Promise.resolve(Response.json({ notAPointer: true })),
    ])
      expect((await resolveDebianImage(reply)).version).toBe("1");
    expect((await failure(get(4, 404))).reason).toBe("unpublished");
  } finally {
    unbind();
  }
});
test("a corrupted cached pointer falls back to unavailable error instead of throwing raw syntax error", async () => {
  const local = new Map<string, string>([
    ["yore.linux.debian.pointer.https://yore.computer", "{not-json"],
  ]);
  const unbind = bindTestStorage(local);
  try {
    const err = await failure(
      resolveDebianImage(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    expect(err.reason).toBe("unreachable");
    local.set("yore.linux.debian.pointer.https://yore.computer", JSON.stringify({ bogus: 1 }));
    const err2 = await failure(
      resolveDebianImage(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    expect(err2.reason).toBe("unreachable");
  } finally {
    unbind();
  }
});
test("the image origin override is honored only on dev and preview origins", () => {
  expect(allowsImageOriginOverride("http://localhost:8000")).toBe(true);
  expect(allowsImageOriginOverride("http://127.0.0.1:8977")).toBe(true);
  expect(allowsImageOriginOverride("https://pc-previews.eric-c6b.workers.dev")).toBe(true);
  expect(allowsImageOriginOverride("https://yore.computer")).toBe(false);
  expect(allowsImageOriginOverride("")).toBe(false);
});

import { prefetchDebianImage } from "../../../platform/vendors/unkernel/client.ts";
import type {
  EnginePorts,
  FromWorker,
  ToWorker,
} from "../../../platform/vendors/unkernel/protocol.ts";
test("Make available offline posts prefetch-all and waits for completion", async () => {
  const posts: ToWorker[] = [];
  let emit!: (m: FromWorker) => void;
  const work = prefetchDebianImage(
    { url: "/debian", bytes: 512, cache: "linux-debian-v1" },
    () => {},
    () => ({
      on(cb) {
        emit = cb;
        return () => {};
      },
      terminate() {},
      ports: {} as EnginePorts,
      post(m) {
        posts.push(m);
      },
    }),
  );
  expect(posts[0]?.t).toBe("prefetch-all");
  emit({ t: "prefetched" });
  await work;
});
