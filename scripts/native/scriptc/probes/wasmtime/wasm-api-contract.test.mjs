import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./wasm-api.mjs", import.meta.url), "utf8");
const begin = source.indexOf("function writeValue(");
const end = source.indexOf("function readValue(", begin);
if (begin < 0 || end < 0) throw new Error("Wasm scratch-value writer is absent");
const writer = source.slice(begin, end);
/** Executes the actual JS scalar writer without loading node:ffi or Wasmtime.
 * @param {unknown} value */
function writeI64(value) {
  const scratch = new DataView(new ArrayBuffer(8));
  runInNewContext(writer + "\nwriteValue(0,T_I64,value);", {
    scratch,
    value,
    T_I32: 0,
    T_I64: 1,
    T_F32: 2,
    T_F64: 3,
    T_FUNCREF: 5,
    BigInt,
  });
  return scratch.getBigInt64(0, true);
}

test("historical Wasmtime JS i64 writer preserves BigInt object receiver, number hint and result", () => {
  const hints = [];
  const value = {
    /** @param {string} hint */
    [Symbol.toPrimitive](hint) {
      hints.push({ hint, receiver: this === value });
      return "9223372036854775809";
    },
  };
  expect(writeI64(value)).toBe(BigInt.asIntN(64, 9223372036854775809n));
  expect(hints).toEqual([{ hint: "number", receiver: true }]);
  const legacy = {
    valueOf() {
      expect(this).toBe(legacy);
      return 17;
    },
  };
  expect(writeI64(legacy)).toBe(17n);
});

test("historical Wasmtime JS i64 writer preserves custom ToPrimitive throw identity", () => {
  for (const failure of [new Error("coercion failure"), Symbol("failure"), undefined]) {
    const value = {
      [Symbol.toPrimitive]() {
        // Non-Error values deliberately test the original coercion exception identity.
        // oxlint-disable-next-line typescript/only-throw-error
        throw failure;
      },
    };
    const sentinel = Symbol("not thrown");
    /** @type {unknown} */
    let caught = sentinel;
    try {
      writeI64(value);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(failure);
  }
  expect(() => writeI64(Symbol("invalid integer"))).toThrow(TypeError);
  expect(writeI64(true)).toBe(1n);
  expect(writeI64("42")).toBe(42n);
});
