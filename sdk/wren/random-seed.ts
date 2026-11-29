// The seed range wrenSetRandomSeed takes (an unsigned 32-bit C int), checked
// where a seed enters the engine (createVM's randomSeed, setRandomSeed) so a
// bad one fails loudly instead of wrapping around in the `>>> 0`.

/** `seed`, if it is a whole number from 0 to 4294967295; throws otherwise. */
export function checkRandomSeed(seed: number): number {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError(
      `wren: a random seed must be a whole number from 0 to 4294967295, not ${String(seed)}`,
    );
  return seed;
}
