import { expect, test } from "bun:test";
import { systemCallFilter, type Machine } from "./system-calls.ts";

const AUDIT = { x64: 0xc000003e, arm64: 0xc00000b7 };
const ALLOWED = 0x7fff0000;
const [EPERM, ENOSYS, EAFNOSUPPORT] = [0x50001, 0x50026, 0x50061];

/** What the filter says of a call, as the kernel would run it. */
function answer(
  filter: Uint8Array,
  audit: number,
  call: number,
  ...given: readonly number[]
): number {
  const data = new DataView(new ArrayBuffer(64));
  data.setUint32(0, call, true);
  data.setUint32(4, audit, true);
  for (const [index, value] of given.entries()) data.setUint32(16 + index * 8, value, true);
  const code = new DataView(filter.buffer);
  let held = 0;
  for (let at = 0; at < filter.length; at += 8) {
    const [ifSo, ifNot] = [code.getUint8(at + 2) * 8, code.getUint8(at + 3) * 8];
    const value = code.getUint32(at + 4, true);
    const operation = code.getUint16(at, true);
    if (operation === 0x20) held = data.getUint32(value, true);
    else if (operation === 0x15) at += held === value ? ifSo : ifNot;
    else if (operation === 0x35) at += held >= value ? ifSo : ifNot;
    else if (operation === 0x45) at += (held & value) !== 0 ? ifSo : ifNot;
    else if (operation === 0x06) return value;
    else throw new Error(`no such operation: ${operation.toString(16)}`);
  }
  throw new Error("the filter has no end");
}

const CALLS = {
  x64: { read: 0, clone: 56, ioctl: 16, socket: 41, mount: 165, ptrace: 101 },
  arm64: { read: 63, clone: 220, ioctl: 29, socket: 198, mount: 40, ptrace: 117 },
};

test.each(["x64", "arm64"] as const)("on %s, ordinary calls go through", (machine: Machine) => {
  const of = CALLS[machine];
  const filter = systemCallFilter(machine);
  const says = (call: number, ...given: number[]) => answer(filter, AUDIT[machine], call, ...given);
  expect(says(of.read)).toBe(ALLOWED);
  expect(says(of.clone, 0x3d0f00)).toBe(ALLOWED);
  expect(says(of.clone, 0x10000000 | 17)).toBe(EPERM);
  expect(says(of.mount)).toBe(EPERM);
  expect(says(435)).toBe(ENOSYS);
  expect(says(of.ioctl, 1, 0x5401)).toBe(ALLOWED);
  expect(says(of.ioctl, 1, 0x5412)).toBe(EPERM);
  expect(says(of.ioctl, 1, 0x541c)).toBe(EPERM);
});

test.each(["x64", "arm64"] as const)("on %s, only some sockets are made", (machine: Machine) => {
  const { socket } = CALLS[machine];
  const filter = systemCallFilter(machine);
  const says = (...given: number[]) => answer(filter, AUDIT[machine], socket, ...given);
  for (const family of [1, 2, 10]) expect(says(family, 1, 0)).toBe(ALLOWED);
  expect(says(16, 3, 0)).toBe(ALLOWED);
  expect(says(16, 3, 12)).toBe(EAFNOSUPPORT);
  expect(says(38, 5, 0)).toBe(EAFNOSUPPORT);
});

test("programs may look into each other only when they are said to", () => {
  const { ptrace } = CALLS.x64;
  expect(answer(systemCallFilter("x64"), AUDIT.x64, ptrace)).toBe(EPERM);
  expect(answer(systemCallFilter("x64", { traces: true }), AUDIT.x64, ptrace)).toBe(ALLOWED);
});

test("a call of another kind of processor's is not there", () => {
  const filter = systemCallFilter("x64");
  expect(answer(filter, 0x40000003, 11)).toBe(ENOSYS);
  expect(answer(filter, AUDIT.x64, 0x40000000)).toBe(ENOSYS);
});
