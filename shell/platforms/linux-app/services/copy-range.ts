// Long files that the system copies a piece at a time, for an app that shows
// how far a copy is. Within one file server the server does it.
import { bindCopyRangeHost } from "../../../../sdk/platform/copy-range.ts";
import { createCopyRanges } from "../../../../sdk/platform/native/linux/copy-range.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";
import { bindSeam } from "../../seams.ts";

const bindCopyRanges: SingleAppBinding = () => {
  const ranges = createCopyRanges();
  const unbind = bindSeam("bindCopyRangeHost", () => bindCopyRangeHost(ranges.host));
  return async () => {
    unbind();
    await ranges.dispose();
  };
};
export default bindCopyRanges;
