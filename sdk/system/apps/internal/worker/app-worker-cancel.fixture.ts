// A worker app whose show is cancelled by the user (a declined Setup): the
// cancel crosses to main still a cancel, so no launch alert is shown.
import { CancelError } from "../../../packages/cancel.ts";

export function create() {
  return {
    show: () => Promise.reject(new CancelError("fixture-disc")),
  };
}
