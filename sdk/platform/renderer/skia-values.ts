/** Read a native Skia rectangle only when the ABI returned all four edges. */
export function skiaRect(value: ArrayLike<number>): readonly [number, number, number, number] {
  const left = value[0];
  const top = value[1];
  const right = value[2];
  const bottom = value[3];
  if (left === undefined || top === undefined || right === undefined || bottom === undefined)
    throw new RangeError("Skia returned an incomplete rectangle");
  return [left, top, right, bottom];
}

/** Read a native Skia color only when the ABI returned all four channels. */
export function skiaColor(value: ArrayLike<number>): readonly [number, number, number, number] {
  const red = value[0];
  const green = value[1];
  const blue = value[2];
  const alpha = value[3];
  if (red === undefined || green === undefined || blue === undefined || alpha === undefined)
    throw new RangeError("Skia returned an incomplete color");
  return [red, green, blue, alpha];
}

/** Read one value that a caller's index calculation requires to exist. */
export function skiaAt<T extends {}>(
  values: readonly (T | undefined)[],
  index: number,
  label: string,
): T {
  const value = values[index];
  if (value === undefined) throw new RangeError(`${label} index ${index} is out of bounds`);
  return value;
}
