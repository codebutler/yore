// The host side of the Date value's statics (date.ts): the local date and
// time from js/time.ts's clock, which a test can pin.

import { implement } from "../bindings/define.ts";
import { now as wallClock } from "../../time.ts";
import { localDate } from "../local-date.ts";
import { DateValue } from "./date.ts";

/** `clock` gives the epoch milliseconds "now" means (Wrench's fixtures pin it). */
export function dateHost(clock: () => number = () => wallClock().getTime()) {
  return implement(DateValue, {
    now: () => localDate(clock()),
    fromEpoch: ({ ms }) => localDate(ms),
  });
}
