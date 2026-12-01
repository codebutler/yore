import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { buildIso } from "./iso-builder.ts";

// Write the image and the report consumed by publish-staged-disc.yml.
/** @param {string} path @param {string} volumeLabel @param {Record<string, Uint8Array>} files */
export function writeDisc(path, volumeLabel, files) {
  const image = buildIso({ volumeLabel, files });
  const report = {
    bytes: image.length,
    sha256: createHash("sha256").update(image).digest("hex"),
  };
  writeFileSync(path, image);
  writeFileSync(path + ".json", JSON.stringify(report, null, 2) + "\n");
  console.log(path, report);
}
