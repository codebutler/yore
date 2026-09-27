import type { SkParagraph } from "../../skia/types/Paragraph/index.js";
import type { GroupProps } from "./Common.js";
export interface ParagraphProps extends GroupProps {
    paragraph: SkParagraph | null;
    x: number;
    y: number;
    width: number;
}
