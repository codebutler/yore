import type { SkJSIInstance } from "../JsiInstance.js";
import type { SkTypeface } from "../Typeface/index.js";
import type { FontStyle } from "./Font.js";
export interface SkFontMgr extends SkJSIInstance<"FontMgr"> {
    countFamilies(): number;
    getFamilyName(index: number): string;
    matchFamilyStyle(name: string, style: FontStyle): SkTypeface;
}
