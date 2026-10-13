import { Icon } from "../widgets/icon.ts";

export function compositeGlyphFixture() {
  return new Icon(
    { base: "px-folder", inside: "px-mail", overlay: "px-play" },
    { box: 28, icon: 24 },
  );
}

export const compositeGlyphGeometry = [
  { role: "base", left: 2, top: 2, width: 24, height: 24 },
  { role: "inside", left: 8.6, top: 10, width: 10.8, height: 10.8 },
  { role: "overlay", left: 18, top: 18, width: 12, height: 12 },
] as const;
