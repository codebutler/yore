import { rejection } from "../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fetch as httpFetch, upload } from "../net/http.ts";
import { resolveMediaDisplayUrl } from "../system/nostr/internal/media-url.ts";
import { isFetchable, webFetch } from "./web-fetch.ts";

test("an address a program gives never reads the computer's files", async () => {
  const folder = await mkdtemp(join(tmpdir(), "yore-web-fetch-"));
  try {
    const path = join(folder, "secret.txt");
    await writeFile(path, "secret");
    const address = pathToFileURL(path).href;
    // Bun itself would answer each of these with the file.
    expect(await (await fetch(address)).text()).toBe("secret");
    const spellings = [
      address,
      address.replace("file:", "FILE:"),
      ` ${address}`,
      address.replace("file:", "fi\nle:"),
      `file:${path}`,
      `file://localhost${path}`,
    ];
    for (const spelling of spellings) {
      expect(isFetchable(spelling)).toBe(false);
      expect((await rejection(webFetch(spelling))).message).toContain("Not an address on the web");
      expect((await rejection(httpFetch(spelling))).message).toContain("Not an address on the web");
      expect((await rejection(upload(spelling, new Uint8Array([1])))).message).toContain(
        "Not an address on the web",
      );
      // No blob address of the file's bytes, which could then be read.
      expect((await rejection(resolveMediaDisplayUrl(spelling))).message).toContain(
        "only http(s) allowed",
      );
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the web, a blob and a data address are still read", async () => {
  expect(isFetchable("https://example.org/a")).toBe(true);
  expect(isFetchable("img/icons/manifest.json")).toBe(true);
  expect(isFetchable("//example.org/a")).toBe(true);
  expect(isFetchable("s3://bucket/key")).toBe(false);
  expect(await (await webFetch("data:text/plain,hello")).text()).toBe("hello");
  const url = URL.createObjectURL(new Blob(["made here"]));
  expect(await (await webFetch(url)).text()).toBe("made here");
  URL.revokeObjectURL(url);
});
