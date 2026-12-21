// The launch-failure reporter bound to the Dialog service: a screen modal,
// since a launch from the Start menu, a desktop icon or a URL has no owning
// window. Hosts pass it to the app runtime as `events.launchFailed`, and the
// opener seams (file-opener, urls) call it for the failures they see past the
// runtime. See launch-failure.ts.
import { alertDialog } from "../../dialog.ts";
import { createLaunchFailureReporter } from "./launch-failure.ts";

export const reportLaunchFailure = createLaunchFailureReporter(({ message, title }) =>
  alertDialog(message, { title }),
);
