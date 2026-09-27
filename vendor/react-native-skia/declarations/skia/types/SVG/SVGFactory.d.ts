import type { SkData } from "../Data/index.js";
import type { SkFontMgr } from "../Font/FontMgr.js";
import type { SkSVG } from "./SVG.js";
export interface SVGFactory {
    MakeFromData(data: SkData, fontMgr?: SkFontMgr | null, assets?: Record<string, SkData | null>): SkSVG | null;
    MakeFromString(str: string, fontMgr?: SkFontMgr | null, assets?: Record<string, SkData | null>): SkSVG | null;
}
