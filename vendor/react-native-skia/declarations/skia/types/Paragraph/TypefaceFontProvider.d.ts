import type { SkFontMgr } from "../Font/index.js";
import type { SkTypeface } from "../Typeface/index.js";
export interface SkTypefaceFontProvider extends SkFontMgr {
    /**
     * Registers a given typeface with the given family name.
     * @param typeface - Typeface.
     * @param family
     */
    registerFont(typeface: SkTypeface, familyName: string): void;
}
