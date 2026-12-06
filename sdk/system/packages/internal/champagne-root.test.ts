import { test, expect } from "bun:test";
import { resolveChampagneRoot, ChampagneRootUnavailableError } from "./champagne-root.ts";
import { bindTestStorage } from "../../../platform/storage-test-fixture.ts";

const pointer = {
  version: "1",
  image: { url: "1/root.pieces", bytes: 1945675598, sha256: "b".repeat(64) },
  seed: "1/seed.json",
  hints: "1/hints.json",
};
function get(body: unknown = pointer, status = 200) {
  return resolveChampagneRoot((url) => {
    expect(url).toEndWith("/packages/champagne-root/latest.json");
    return Promise.resolve(Response.json(body, { status }));
  });
}
async function failure(work: Promise<unknown>) {
  const error = await work.catch((e: unknown) => e);
  if (!(error instanceof ChampagneRootUnavailableError)) throw new Error("expected unavailable");
  return error;
}

test("resolves latest.json, its URLs relative to the pointer", async () => {
  const base = "https://yore.computer/packages/champagne-root/";
  expect(await get()).toEqual({
    version: "1",
    url: base + "1/root.pieces",
    bytes: 1945675598,
    sha256: "b".repeat(64),
    seed: base + "1/seed.json",
    hints: base + "1/hints.json",
    cache: "champagne-root-" + "b".repeat(16),
  });
});

test("seed and hints are optional", async () => {
  const root = await get({ version: "2", image: pointer.image });
  expect(root.seed).toBeNull();
  expect(root.hints).toBeNull();
  expect(root.cache).toBe("champagne-root-" + "b".repeat(16));
});

test("a 404 pointer is an unpublished system", async () => {
  expect((await failure(get(pointer, 404))).reason).toBe("unpublished");
});

test("a malformed pointer is refused", async () => {
  for (const body of [
    { ...pointer, version: "../x" },
    { ...pointer, image: { ...pointer.image, sha256: "nope" } },
    { ...pointer, image: { ...pointer.image, bytes: -1 } },
  ])
    expect(await get(body).catch((e: unknown) => (e instanceof Error ? e.message : ""))).toBe(
      "Invalid Mac OS X pointer",
    );
});

test("any failure but a 404 falls back to the last good pointer", async () => {
  const unbind = bindTestStorage(new Map());
  try {
    const down = () => Promise.reject(new TypeError("Failed to fetch"));
    expect((await failure(resolveChampagneRoot(down))).reason).toBe("unreachable");
    await get();
    expect((await resolveChampagneRoot(down)).version).toBe("1");
    expect(
      (await resolveChampagneRoot(() => Promise.resolve(new Response("down", { status: 503 }))))
        .version,
    ).toBe("1");
  } finally {
    unbind();
  }
});
