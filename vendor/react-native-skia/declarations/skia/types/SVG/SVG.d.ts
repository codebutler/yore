import type { SkJSIInstance } from "../JsiInstance.js";
export interface SkSVG extends SkJSIInstance<"SVG"> {
    width(): number;
    height(): number;
}
