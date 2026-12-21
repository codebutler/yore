// What a launch that fails shows. Every launcher (the Start menu, desktop
// icons, Quick Launch, Filer's Open and Open With, Run, startup items, URL
// handlers) used to fire the launch and forget it: the rejection was
// collected by its owner's retirement, or logged, and nothing appeared on
// screen. The app runtime and the opener seams now hand every failure to one
// reporter, so a failed launch looks the same on every host and for every app.
//
// This module is the policy and stays headless (no dialog, no DOM): which
// failures are news, the alert's text, and the identity check that keeps one
// failure from being shown twice as it is rethrown up through the layers
// that each catch it. `launch-alert.ts` binds it to the Dialog service.

/** A failure that is the user's choice or the system's own bookkeeping, not
 *  something to tell the user about: a cancelled install, an aborted wait, a
 *  launch the runtime superseded (stale) or ended with the session (disposed).
 *  A broken alias is shown by its caller (the desktop's toast). */
export function isLaunchCancellation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, code } = error as { name?: unknown; code?: unknown };
  return (
    code === "CANCELLED" ||
    code === "EBROKENALIAS" ||
    name === "AbortError" ||
    name === "AppRuntimeStaleOperationError" ||
    name === "AppRuntimeDisposedError"
  );
}

// Failures already shown, by identity: the runtime reports a failure and
// rethrows it, and the opener that called it reports what reaches it.
const reported = new WeakSet();

/** Whether `error` has already been shown to the user by the launch reporter. */
export function launchFailureReported(error: unknown): boolean {
  return !!error && typeof error === "object" && reported.has(error);
}

/** The app a failure belongs to, as the alert names it. */
export interface LaunchFailureApp {
  readonly id: string;
  readonly label: string;
}

/** The alert for a failed launch. */
export interface LaunchFailureNotice {
  readonly message: string;
  readonly title: string;
}

/** The alert's text: what failed, then why. */
export function launchFailureNotice(label: string, error: unknown): LaunchFailureNotice {
  const reason = error instanceof Error ? error.message || error.name : String(error);
  return {
    message: reason ? `${label} couldn’t open.\n\n${reason}` : `${label} couldn’t open.`,
    title: "Can’t open",
  };
}

/** Shows a launch failure. Resolves when the alert is dismissed. */
export type LaunchFailureAlert = (notice: LaunchFailureNotice) => Promise<unknown>;

/**
 * The one launch-failure reporter: logs the whole error, then shows the
 * alert, once per failure. Cancellations and failures already shown are
 * ignored, so every layer a failure passes through may report it.
 */
export function createLaunchFailureReporter(alert: LaunchFailureAlert) {
  return (app: LaunchFailureApp, error: unknown): void => {
    if (isLaunchCancellation(error) || launchFailureReported(error)) return;
    if (error && typeof error === "object") reported.add(error);
    console.error(`[apps] ${app.label} (${app.id}) couldn’t open:`, error);
    let shown: Promise<unknown>;
    try {
      shown = alert(launchFailureNotice(app.label, error));
    } catch (alertError) {
      console.error("[apps] the alert about it failed too:", alertError);
      return;
    }
    // An alert still open when the session ends rejects; that is not news.
    void shown.catch((alertError: unknown) => {
      console.error("[apps] the alert about it failed too:", alertError);
    });
  };
}
