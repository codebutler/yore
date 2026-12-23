// The pictures of another desktop, read by what draws the app's windows.
// Given to an app whose code views one (Porthole).

import { bindSeam } from "../../seams.ts";
import { unavailable } from "../../unavailable.ts";
import { bindDesktopImageDecoder } from "../../../../sdk/platform/desktop-image.ts";
import { nativeDesktopImageDecoder } from "../../../../sdk/platform/native/desktop-image.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindDesktopImage: SingleAppBinding = ({ drawing, platformName }) =>
  bindSeam("bindDesktopImageDecoder", () =>
    bindDesktopImageDecoder(
      drawing
        ? nativeDesktopImageDecoder(drawing.kit)
        : // A check's session draws nothing.
          {
            decode: () =>
              Promise.resolve().then(() => unavailable("Remote Desktop's picture", platformName)),
          },
    ),
  );
export default bindDesktopImage;
