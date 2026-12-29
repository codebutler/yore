import { expect, test } from "bun:test";
import { bindFileHost, canDownload, downloadUrl } from "./files.ts";

test("saving outside the desktop is offered only by a host that can", () => {
  expect(canDownload()).toBe(false);
  const native = bindFileHost({ pickLocalFile() {} });
  expect(canDownload()).toBe(false);
  expect(() => {
    downloadUrl("blob:x", "x.bin");
  }).toThrow("unavailable on this host");
  native();
  const saved: string[] = [];
  const browser = bindFileHost({
    pickLocalFile() {},
    downloadUrl: (_url, name) => saved.push(name),
  });
  expect(canDownload()).toBe(true);
  downloadUrl("blob:x", "x.bin");
  expect(saved).toEqual(["x.bin"]);
  browser();
});
