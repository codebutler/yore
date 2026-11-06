import { workerService } from "../host-worker.ts";
import type { LayoutToWorker, LayoutFromWorker } from "./skia-layout-thread.ts";
import type { TextRasterRequest, TextRasterResponse } from "./skia-text-raster-thread.ts";
import type { MeasureWorkerInit } from "./skia-measure-thread.ts";
import type { RichClipboardMode, RichClipboardPayload } from "./rich-clipboard-payload.ts";
import type { RichTextTreeNode } from "./rich-text-contract.ts";

export const layoutWorkerService = workerService<LayoutToWorker, LayoutFromWorker>("Skia layout");
export const textRasterWorkerService = workerService<
  TextRasterRequest | MeasureWorkerInit,
  TextRasterResponse
>("Skia text raster");
export const richClipboardWorkerService = workerService<
  { readonly root: RichTextTreeNode; readonly mode: RichClipboardMode },
  | {
      readonly type: "result";
      readonly payload: RichClipboardPayload;
      readonly sourceText?: boolean;
    }
  | { readonly type: "error"; readonly message: string }
>("rich clipboard");
