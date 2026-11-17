import { execFile } from "node:child_process";
import { createNativeExternalLinks } from "../../sdk/platform/native/external-links.ts";

/** The actual Node-compatible OS process launcher stays in native composition. */
export function nativeExternalLinks(reportError: (error: unknown) => void) {
  return createNativeExternalLinks({
    platform: process.platform,
    reportError,
    launch(executable, args, complete) {
      execFile(executable, [...args], (error) => {
        complete(error);
      });
    },
  });
}
