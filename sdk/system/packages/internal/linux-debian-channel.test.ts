import { test, expect } from "bun:test";
import { resolveDebianImage } from "./linux-debian-channel.ts";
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
test("ABI mismatch", () => {
  expect(get(5)).rejects.toThrow("Debian image needs engine ABI 5, this build has 4");
});
test("404 pointer", () => {
  expect(get(4, 404)).rejects.toThrow("Not published yet");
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
