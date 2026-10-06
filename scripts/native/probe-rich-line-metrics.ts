// Direct paragraph diagnostic: bypasses shared admission to expose backend metrics.
// Reports actual geometry; does not substitute for verified artifact provenance.
import { readFileSync } from "node:fs";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
const library = process.argv[2];
if (!library)
  throw new Error("Usage: bun scripts/native/probe-rich-line-metrics.ts <explicit-dylib>");
const owner = createNativeSkia(library);
const kit = owner.kit,
  fonts = kit.TypefaceFontProvider.Make();
fonts.registerFont(
  new Uint8Array(readFileSync(new URL("../../fonts/MonaspaceKryptonVar.woff2", import.meta.url))),
  "probe",
);
const results = [];
try {
  for (const height of [0, 80, 80.5, 160]) {
    const builder = kit.ParagraphBuilder.MakeFromFontProvider(
      new kit.ParagraphStyle({
        applyRoundingHack: false,
        disableHinting: true,
        textStyle: {
          fontFamilies: ["probe"],
          fontSize: 20,
          heightMultiplier: 1.2,
          halfLeading: true,
        },
        strutStyle: {
          strutEnabled: true,
          forceStrutHeight: false,
          fontFamilies: ["probe"],
          fontSize: 20,
          heightMultiplier: 1.2,
          cssLineHeight: 24,
        },
      }),
      fonts,
    );
    try {
      builder.pushStyle(
        new kit.TextStyle({
          fontFamilies: ["probe"],
          fontSize: 40,
          heightMultiplier: height / 40,
          halfLeading: true,
        }),
      );
      builder.addText("word");
      builder.pop();
      builder.addText("\u200b");
      const paragraph = builder.build();
      try {
        paragraph.layout(500);
        results.push({
          authored: height,
          height: paragraph.getHeight(),
          lines: paragraph.getLineMetrics(),
        });
      } finally {
        paragraph.delete();
      }
    } finally {
      builder.delete();
    }
  }
} finally {
  fonts.delete();
  owner.dispose();
}
console.log(JSON.stringify({ results, resources: owner.resources }));
