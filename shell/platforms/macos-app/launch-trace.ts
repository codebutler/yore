// The standalone apps' launch trace. `YORE_NATIVE_LAUNCH_TRACE=1` logs, once,
// when the first frame that shows an app window is drawn: milliseconds
// since the runtime started (`performance.now()`) and the wall clock, so a
// launcher can also measure from the moment it launched the app. The macOS
// and iOS roots call it at the same point, so their numbers compare.

const ON = process.env["YORE_NATIVE_LAUNCH_TRACE"] === "1";

export interface LaunchTrace {
  /** Whether the trace is on (`YORE_NATIVE_LAUNCH_TRACE=1`). */
  readonly enabled: boolean;
  /** A frame that shows an app window was presented. */
  presented(): void;
}

export function launchTrace(platform: string): LaunchTrace {
  let done = !ON;
  return {
    enabled: ON,
    presented() {
      if (done) return;
      done = true;
      console.error(
        "[native-launch]",
        JSON.stringify({
          platform,
          firstAppFrameMs: Math.round(performance.now()),
          wallMs: Date.now(),
        }),
      );
    },
  };
}
