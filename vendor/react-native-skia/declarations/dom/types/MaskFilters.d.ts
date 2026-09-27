import type { BlurStyle } from "../../skia/types/index.js";
import type { SkEnum } from "./Common.js";
export interface BlurMaskFilterProps {
    style: SkEnum<typeof BlurStyle>;
    blur: number;
    respectCTM: boolean;
}
