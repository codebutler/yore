import type { SlideObject, SlideMode } from "../../platform/renderer/slide-contract.ts";
import { Widget } from "./widget.ts";

/** Slide content shared with Play/Present; in-place editing lands in S3b. */
export class SlideObjectView extends Widget {
  constructor(object: SlideObject, mode: SlideMode = "author") {
    super("slide-object");
    const copy: SlideObject =
      object.kind === "text"
        ? { ...object, runs: object.runs?.map((run) => ({ ...run })) }
        : { ...object };
    this.content({ slideObject: { object: copy, mode } });
    this.fill();
  }
}
