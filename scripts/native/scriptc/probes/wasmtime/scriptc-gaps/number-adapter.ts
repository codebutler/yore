// The builtin Number viewed as a (number | bigint) => number | bigint function.
type Convert = (value: number | bigint) => number | bigint;
// The explicit intrinsic adapter is part of this historical compiler reproduction.
// oxlint-disable-next-line typescript/no-unnecessary-type-conversion
const bits = Number(process.argv.length > 99 ? 64 : 32);
const toWord: Convert = bits == 32 ? Number : BigInt;
console.log(typeof toWord(7), toWord(7));
