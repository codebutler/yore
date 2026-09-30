import { Color } from "../../../std/color.ts";
import { Image } from "../widgets/image.ts";

/** Shared DOM/Skia fixture; the source has a natural size of 4 by 2 pixels. */
export function imageSizingCases(source: string) {
  return [
    { name: "padding-min-width", image: new Image(source).minW(8).p(1), width: 8, height: 5 },
    {
      name: "content-box-width",
      image: new Image(source).boxContent().w(8).p(1),
      width: 10,
      height: 6,
    },
    { name: "padding-intrinsic", image: new Image(source).p(1), width: 6, height: 4 },
    { name: "padding-width", image: new Image(source).w(8).p(1), width: 8, height: 5 },
    {
      name: "border-width",
      image: new Image(source).w(8).border(Color.rgb(0, 0, 0), 1),
      width: 8,
      height: 5,
    },
    { name: "max-width", image: new Image(source).maxW(2), width: 2, height: 1 },
    { name: "max-height", image: new Image(source).maxH(1), width: 2, height: 1 },
    { name: "min-width", image: new Image(source).minW(8), width: 8, height: 4 },
    { name: "min-height", image: new Image(source).minH(4), width: 8, height: 4 },
    { name: "percent-width", image: new Image(source).w("50%"), width: 4, height: 2 },
    { name: "intrinsic", image: new Image(source), width: 4, height: 2 },
    { name: "width", image: new Image(source).w(8), width: 8, height: 4 },
    { name: "height", image: new Image(source).h(4), width: 8, height: 4 },
    { name: "auto-height", image: new Image(source).w(8).h("auto"), width: 8, height: 4 },
    { name: "auto-width", image: new Image(source).w("auto").h(4), width: 8, height: 4 },
    { name: "explicit-both", image: new Image(source).w(8).h(8), width: 8, height: 8 },
  ];
}
