import type { SkCanvas } from "../Canvas.js";
import type { SkJSIInstance } from "../JsiInstance.js";
import type { SkRect } from "../Rect.js";
import type { SkPicture } from "./Picture.js";
export interface SkPictureRecorder extends SkJSIInstance<"PictureRecorder"> {
    /**
     * Returns a canvas on which to draw. When done drawing, call finishRecordingAsPicture()
     *
     * @param bounds - a rect to cull the results.
     */
    beginRecording(bounds?: SkRect): SkCanvas;
    /**
     * Returns the captured draw commands as a picture and invalidates the canvas returned earlier.
     */
    finishRecordingAsPicture(): SkPicture;
}
