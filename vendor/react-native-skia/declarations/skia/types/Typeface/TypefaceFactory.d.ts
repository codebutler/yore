import type { SkData } from "../Data/index.js";
import type { SkTypeface } from "./Typeface.js";
export interface TypefaceFactory {
    MakeFreeTypeFaceFromData(data: SkData): SkTypeface | null;
}
