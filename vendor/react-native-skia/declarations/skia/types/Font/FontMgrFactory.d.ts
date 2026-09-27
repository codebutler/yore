import type { SkFontMgr } from "./FontMgr.js";
export interface FontMgrFactory {
    System(): SkFontMgr;
}
