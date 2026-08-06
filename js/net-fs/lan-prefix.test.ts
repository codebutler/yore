import { describe, expect, test } from "bun:test";
import { resolveByLanPrefixIn } from "./lan-prefix.ts";
import { toLanPrefix, IDENTITY_YORE } from "../vnet/yore6-addr.ts";

const A = "a1b2c3d4e5f6789012345678abcdef01a1b2c3d4e5f6789012345678abcdef01";
// Shares A's first 40 bits (a1 b2 c3 d4 e5) — derives the SAME /64.
const A2 = "a1b2c3d4e5ffffffffffffffffffffffa1b2c3d4e5ffffffffffffffffffffff";
const B = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const prefixOf = (pk: string) => toLanPrefix(IDENTITY_YORE, pk).bytes;

describe("resolveByLanPrefixIn", () => {
  test("single match resolves to that key", () => {
    expect(resolveByLanPrefixIn([A, B], prefixOf(A))).toEqual({ pubkey: A });
  });

  test("no match → null", () => {
    expect(resolveByLanPrefixIn([B], prefixOf(A))).toBeNull();
  });

  test("two distinct keys sharing the 40-bit hint → fail closed (ambiguous)", () => {
    expect(resolveByLanPrefixIn([A, A2], prefixOf(A))).toEqual({ ambiguous: true });
  });

  test("duplicate roster entries for the SAME key are not ambiguous", () => {
    expect(resolveByLanPrefixIn([A, A, B], prefixOf(A))).toEqual({ pubkey: A });
  });

  test("malformed keys are skipped", () => {
    expect(resolveByLanPrefixIn(["zz", A], prefixOf(A))).toEqual({ pubkey: A });
  });
});
