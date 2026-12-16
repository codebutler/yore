import { describe, expect, test } from "bun:test";
import {
  OPFS_ENCODED_PREFIX,
  decodeOpfsSegment,
  encodeOpfsSegment,
  needsOpfsSegmentEncoding,
} from "./opfs-segment.ts";

describe("OPFS segment codec", () => {
  test("leaves ordinary printable ASCII filenames unchanged", () => {
    const names = [
      "hello.txt",
      "sudoers",
      "libc6:arm64.list",
      "100%done.txt",
      "a b=c+d@e.pem",
      ".bashrc",
      "NetLock_Arany_=Class_Gold=_ASCII.pem",
    ];
    for (const name of names) {
      expect(needsOpfsSegmentEncoding(name)).toBe(false);
      expect(encodeOpfsSegment(name)).toBe(name);
      expect(decodeOpfsSegment(name)).toBe(name);
    }
  });

  test("round-trips non-ASCII UTF-8 filenames (including Debian NetLock cert) as pure ASCII", () => {
    const names = [
      "NetLock_Arany_=Class_Gold=_Főtanúsítvány.pem",
      "NetLock_Arany_=Class_Gold=_Főtanúsítvány.crt",
      "café.txt",
      "日本語ファイル.md",
      "emoji-🚀.txt",
      "50%_café.txt",
    ];
    for (const name of names) {
      expect(needsOpfsSegmentEncoding(name)).toBe(true);
      const encoded = encodeOpfsSegment(name);
      expect(encoded.startsWith(OPFS_ENCODED_PREFIX)).toBe(true);
      // Every output character must be printable ASCII without backslash
      expect(/^[\x20-\x5b\x5d-\x7e]+$/.test(encoded)).toBe(true);
      expect(decodeOpfsSegment(encoded)).toBe(name);
    }
  });

  test("round-trips backslashes and control characters as pure safe ASCII", () => {
    const names = [
      "dev-disk-by\\x2duuid-1234.device",
      "line\nbreak.txt",
      "tab\tname.txt",
      "del\x7fname.txt",
      "combo\\100%\\café",
    ];
    for (const name of names) {
      expect(needsOpfsSegmentEncoding(name)).toBe(true);
      const encoded = encodeOpfsSegment(name);
      expect(encoded.includes("\\")).toBe(false);
      expect(/^[\x20-\x5b\x5d-\x7e]+$/.test(encoded)).toBe(true);
      expect(decodeOpfsSegment(encoded)).toBe(name);
    }
  });

  test("is strictly bijective even for literal inputs starting with the escape prefix", () => {
    const names = [
      OPFS_ENCODED_PREFIX,
      `${OPFS_ENCODED_PREFIX}foo`,
      `${OPFS_ENCODED_PREFIX}100%25bar`,
      `${OPFS_ENCODED_PREFIX}café`,
    ];
    const encodedSet = new Set<string>();
    for (const name of names) {
      const encoded = encodeOpfsSegment(name);
      expect(encoded).not.toBe(name);
      expect(encodedSet.has(encoded)).toBe(false);
      encodedSet.add(encoded);
      expect(decodeOpfsSegment(encoded)).toBe(name);
    }
  });

  test("returns malformed prefixed strings untouched on decode", () => {
    expect(decodeOpfsSegment(`${OPFS_ENCODED_PREFIX}%ZZ`)).toBe(`${OPFS_ENCODED_PREFIX}%ZZ`);
    expect(decodeOpfsSegment(`${OPFS_ENCODED_PREFIX}%FF%FE`)).toBe(`${OPFS_ENCODED_PREFIX}%FF%FE`);
  });
});
