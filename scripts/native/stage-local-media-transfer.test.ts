import { promiseFrom } from "../../sdk/std/promise.ts";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  exportLocalMediaTransfer,
  mediaSha256,
} from "../../sdk/system/nostr/internal/local-media-transfer.ts";
import { checkoutAssets } from "./desktop.ts";
import { stageLocalMediaTransfer } from "./stage-local-media-transfer.ts";

test("staged local media serves only the original URL, verifies bytes, and preserves prior roots", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "yore-local-media-stage-"));
  const source = join(scratch, "media.ndjson");
  const stage = join(scratch, "stage");
  const bytes = new Uint8Array([0, 255, 2]);
  const sha = await mediaSha256(new Uint8Array(bytes));
  const url = "https://browser.example/pc/media/" + sha;
  try {
    const parts: Uint8Array[] = [];
    for await (const part of exportLocalMediaTransfer(
      "https://browser.example",
      // oxlint-disable-next-line typescript/require-await -- Streaming fixture preserves asynchronous iteration and rejection scheduling.
      (async function* () {
        yield { url, mime: "image/png", blob: new Blob([bytes]) };
      })(),
    ))
      parts.push(part);
    const valid = new Uint8Array(await new Blob(parts).arrayBuffer());
    await writeFile(source, new TextDecoder().decode(valid).replace("AP8C", "AP8A"));
    {
      expect(stageLocalMediaTransfer(source, stage)).rejects.toThrow("bytes or digest differ");
      await Promise.resolve();
    }
    expect(await Bun.file(stage).exists()).toBe(false);

    await writeFile(source, valid);
    await stageLocalMediaTransfer(source, stage);
    const requests: string[] = [];
    const assets = checkoutAssets(
      scratch,
      (requested) => {
        return promiseFrom(() => {
          requests.push(requested);
          return new Response(new Uint8Array([9]));
        });
      },
      stage,
    );
    expect([...(await assets.read(url))]).toEqual([0, 255, 2]);
    expect([...(await assets.read("https://other.example/media/" + sha))]).toEqual([9]);
    expect(requests).toEqual(["https://other.example/media/" + sha]);
    const receipt: unknown = JSON.parse(
      await readFile(join(stage, "local-media-import-receipt.json"), "utf8"),
    );
    if (receipt === null || typeof receipt !== "object" || !("entries" in receipt))
      throw new Error("Local media receipt has no entries");
    expect(receipt.entries).toEqual([{ url, sha256: sha, mime: "image/png", size: 3 }]);
    {
      expect(stageLocalMediaTransfer(source, stage)).rejects.toThrow();
      await Promise.resolve();
    }
    await writeFile(join(stage, "local-media", sha), new Uint8Array([3, 2, 1]));
    {
      expect(assets.read(url)).rejects.toThrow("differs from its receipt");
      await Promise.resolve();
    }
    expect(requests).toHaveLength(1);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
