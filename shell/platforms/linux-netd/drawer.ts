// `yore-netd draw`: draws the picture of one file that a neighbor asked for,
// and ends (picture-maker.ts is the other side). The file may be the neighbor's
// own work, so this process has nothing but its bytes: they come through its
// input, after a line that says what they are, and the picture leaves through
// its output. Before the picture go two signs, one when it is ready for the
// file and one when it begins to draw: only from there on does the file say how
// long it takes.
import { writeFileSync } from "node:fs";
import { unpacksSmall } from "../../../sdk/platform/drawing/unpacks-small.ts";
import { engineWasmHost } from "../../../sdk/platform/engine-wasm.ts";
import { createNativePixelEncoding } from "../../../sdk/platform/native/pixel-encoding.ts";
import { createNativeSkia } from "../../../sdk/platform/native/skia/ffi.ts";
import {
  drawThumbnail,
  type NativeThumbnailSource,
} from "../../../sdk/platform/native/thumbnail-drawing.ts";
import { firstPage } from "../../../sdk/platform/pdfium/page-raster.ts";
import { loadPdfium } from "../../../sdk/platform/pdfium/wasm.ts";
import { sentPicture } from "../../../sdk/system/neighbors/internal/sent-picture.ts";
import { BEGUN, READY, type DrawingQuestion } from "./drawing-question.ts";

/** The most memory a PDF may take. */
const PDF_MEMORY = 512 * 1024 * 1024;

const say = (bytes: Uint8Array) =>
  new Promise<void>((done, failed) => {
    process.stdout.write(bytes, (error) => {
      if (error) failed(error);
      else done();
    });
  });

async function heard(): Promise<{ question: DrawingQuestion; bytes: Uint8Array<ArrayBuffer> }> {
  const parts: Uint8Array[] = [];
  for await (const part of process.stdin) parts.push(part as Uint8Array);
  const all = new Uint8Array(Buffer.concat(parts));
  const end = all.indexOf(0x0a);
  const question = JSON.parse(new TextDecoder().decode(all.subarray(0, end))) as DrawingQuestion;
  return { question, bytes: all.slice(end + 1) };
}

export async function runDrawer(library: string): Promise<void> {
  try {
    // Where memory runs out this ends, and not the process that asked.
    writeFileSync("/proc/self/oom_score_adj", "1000");
  } catch {
    // (No Linux.)
  }
  const { kit } = createNativeSkia(library);
  await say(Uint8Array.of(READY));
  const { question, bytes } = await heard();
  const { kind, page, px } = question;
  const pdfium = kind === "pdf" ? await loadPdfium(engineWasmHost, () => {}, PDF_MEMORY) : null;
  await say(Uint8Array.of(BEGUN));
  let source: NativeThumbnailSource | null = null;
  if (kind === "text") source = { kind, bytes, page };
  else if (pdfium) {
    const pixels = firstPage(pdfium, bytes, px);
    source = pixels && { kind: "page", pixels };
  } else if (await unpacksSmall(new Blob([bytes]), true)) source = { kind: "image", bytes };
  const drawn = source && drawThumbnail(kit, source, px);
  const picture = drawn && (await sentPicture(drawn, createNativePixelEncoding(kit).encodePixels));
  if (picture) await say(picture);
}
