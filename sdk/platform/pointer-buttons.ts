// The mouse buttons, as the system numbers them and as a pointer sample does
// (a browser's numbers): left 0, middle 1, right 2, back 3, forward 4. A button
// with no name here keeps its own number, so nobody takes it for the left one.

/** SDL's number of a button (left 1, middle 2, right 3, …; 0: none, as in a
 *  move) as a pointer sample's. */
export const pointerButtonOfSdl = (button: number): number => Math.max(0, button - 1);

/** A button in a sample's mask of those held; 0 for one the mask has no place
 *  for. */
export const pointerButtonBit = (button = 0): number => [1, 4, 2, 8, 16][button] ?? 0;

/** SDL's mask of the buttons held as a pointer sample's: the middle and the right
 *  one change places. */
export const pointerButtonsOfSdl = (held: number): number =>
  (held & 0b11001) | ((held & 2) << 1) | ((held & 4) >> 1);
