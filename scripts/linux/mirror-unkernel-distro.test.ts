import { expect, test } from "bun:test";
import { isReleaseRepo, pickDistro, pointerFor, releaseUrl } from "./mirror-unkernel-distro.ts";

const abi = 7;
const sha256 = "0123456789abcdef".repeat(4);
const debian = { name: "debian", file: "debian.erofs", size: 12345, sha256 };
const index = {
  abi,
  distros: [{ ...debian, name: "alpine", file: "alpine.erofs" }, debian],
};

test("picks debian at matching abi", () => {
  expect(pickDistro(index, "debian", abi)).toEqual({
    file: debian.file,
    size: debian.size,
    sha256,
  });
});

test("throws on abi mismatch, naming both numbers", () => {
  expect(() => pickDistro(index, "debian", 8)).toThrow(/\b7\b.*\b8\b/);
});

test("throws when debian is absent", () => {
  expect(() => pickDistro({ ...index, distros: index.distros.slice(0, 1) }, "debian", abi)).toThrow(
    /debian/,
  );
});

test("pointer version is the first 16 hex of sha256", () => {
  expect(pointerFor({ ...debian, abi }, "/packages/linux-debian").version).toBe("0123456789abcdef");
});

test("pointer url is under /packages/linux-debian/<version>/", () => {
  expect(pointerFor({ ...debian, abi }, "/packages/linux-debian")).toEqual({
    version: "0123456789abcdef",
    abi,
    image: {
      url: "/packages/linux-debian/0123456789abcdef/debian.erofs",
      bytes: debian.size,
      sha256,
    },
    packages: "/packages/linux-debian/0123456789abcdef/packages.txt",
  });
});

test("only upstream unkernel and our fork are release sources", () => {
  expect(isReleaseRepo("pithings/unkernel")).toBe(true);
  expect(isReleaseRepo("codebutler/unkernel")).toBe(true);
  expect(isReleaseRepo("someone/unkernel")).toBe(false);
});

test("release url names the repository and escapes the tag", () => {
  expect(releaseUrl("codebutler/unkernel", "debian-sid/20261123")).toBe(
    "https://github.com/codebutler/unkernel/releases/download/debian-sid%2F20261123",
  );
});
