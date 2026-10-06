// Direct paragraph diagnostic: bypasses shared admission to expose backend metrics.
// Reports actual geometry; does not substitute for verified artifact provenance.
import { readFileSync } from "node:fs";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
const library = process.argv[2];
if (!library)
  throw new Error("Usage: bun scripts/native/probe-rich-line-metrics.ts <explicit-dylib>");
const normalParent = process.argv.includes("--normal-parent");
const owner = createNativeSkia(library);
const kit = owner.kit,
  fonts = kit.TypefaceFontProvider.Make();
fonts.registerFont(
  new Uint8Array(readFileSync(new URL("../../fonts/MonaspaceKryptonVar.woff2", import.meta.url))),
  "probe",
);
const shape = (heights: readonly (number | null)[]) => {
  const builder = kit.ParagraphBuilder.MakeFromFontProvider(
    new kit.ParagraphStyle({
      applyRoundingHack: false,
      disableHinting: true,
      textStyle: {
        fontFamilies: ["probe"],
        fontSize: 20,
        heightMultiplier: normalParent ? undefined : 1.2,
        halfLeading: true,
      },
      strutStyle: {
        strutEnabled: true,
        forceStrutHeight: false,
        fontFamilies: ["probe"],
        fontSize: 20,
        heightMultiplier: normalParent ? undefined : 1.2,
        cssLineHeight: normalParent ? undefined : 24,
        cssMetrics: process.argv.includes("--css-metrics"),
      },
    }),
    fonts,
  );
  try {
    for (const height of heights) {
      builder.pushStyle(
        new kit.TextStyle({
          fontFamilies: ["probe"],
          fontSize: 40,
          heightMultiplier: height === null ? undefined : height / 40,
          halfLeading: true,
        }),
      );
      builder.addText("word");
      builder.pop();
    }
    builder.addText("\u200b");
    const paragraph = builder.build();
    try {
      paragraph.layout(500);
      return {
        authored: heights,
        height: paragraph.getHeight(),
        lines: paragraph.getLineMetrics(),
      };
    } finally {
      paragraph.delete();
    }
  } finally {
    builder.delete();
  }
};
let results;
try {
  results = [[0], [80], [80.5], [160], [40, null], [null, 40], [0, null], [null, 0]].map(shape);
} finally {
  fonts.delete();
  owner.dispose();
}
console.log(
  JSON.stringify({ parent: normalParent ? "normal" : 1.2, results, resources: owner.resources }),
);
