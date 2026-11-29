import { rgbaToDataUrl } from "../../../files/internal/plugins/icon-encode.ts";
import { hasCompressionHost } from "../../../../platform/compression.ts";

export function create() {
  let failQuit = false;
  return {
    show() {},
    hide() {},
    isVisible: () => false,
    onQuit() {
      if (failQuit) throw new Error("icon fixture quit failed");
    },
    throwOnQuit() {
      failQuit = true;
    },
    compressionBound: hasCompressionHost,
    icon: () => rgbaToDataUrl(new Uint8ClampedArray([219, 67, 33, 127, 0, 255, 0, 255]), 2, 1),
  };
}
