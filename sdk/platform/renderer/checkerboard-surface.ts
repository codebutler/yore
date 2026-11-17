// The transparency checkerboard a widget's `checkerboardSurface()` paints
// (`PaintState.texture: "checkerboard"`), in both renderers: accent-tinted
// squares of `square` px on a transparent ground, the first tinted square at
// (square, 0) from the padding box's origin.
export const CHECKERBOARD_SURFACE = { square: 8, opacity: 0.06 } as const;
