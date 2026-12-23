import { expect, test } from "bun:test";
import { listResources } from "../../sdk/system/files/internal/plugins/classic-mac/resource-fork.ts";
import { emptyApplication } from "./empty-application.ts";
import { readMacFile } from "./mac-code.ts";

test("the Browser that ends at once is an application without resources", async () => {
  const bytes = emptyApplication();
  const files = {
    stat: (path: string) => Promise.resolve({ path, type: "file" }),
    readBlob: (path: string) =>
      Promise.resolve(new Blob(path.endsWith("/%Browser") ? [bytes as BlobPart] : [])),
    readFork: () => Promise.resolve(null),
  };
  const file = await readMacFile(files as unknown as Parameters<typeof readMacFile>[0], "/Browser");
  expect(file.macType).toBe("APPL");
  expect(listResources(bytes.slice(-46))).toEqual([]);
});
