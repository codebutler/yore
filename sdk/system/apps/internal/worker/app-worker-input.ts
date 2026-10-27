import type { WidgetEventResponse } from "../../../../platform/renderer/types.ts";

/** A failed synchronous read aborts the current gesture, not the app worker. */
export function deliverWorkerInput(
  deliver: () => WidgetEventResponse,
  report: (error: unknown) => void,
): WidgetEventResponse {
  try {
    return deliver();
  } catch (error) {
    report(error);
    return { type: "ignored" };
  }
}
