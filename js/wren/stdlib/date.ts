// Date — one moment in local time, read in one host call so its fields
// always agree (a clock that read the hour, then the minute, could draw
// 10:59 as 10:00). Descriptor only (pure); the implementation is
// date.host.ts, the prose docs/wren/desktop/date.md.

import { defineValue, method } from "../bindings/define.ts";
import { t } from "../bindings/types.ts";

const fields = {
  year: t.int,
  month: t.int,
  day: t.int,
  weekday: t.int,
  hour: t.int,
  minute: t.int,
  second: t.int,
  millisecond: t.int,
  epoch: t.num,
} as const;

/** The shape the statics return (a value cannot name itself). */
const shape = defineValue("Date", { description: "A local date and time.", fields });

export const DateValue = defineValue("Date", {
  description:
    "One moment in local time: year, month (1–12), day, weekday (0 = Sunday), hour, minute, second, millisecond, and epoch (milliseconds since 1970 UTC).",
  fields,
  statics: {
    now: method({}, t.value(shape), "The local date and time now."),
    fromEpoch: method(
      { ms: t.num },
      t.value(shape),
      "The local date and time ms milliseconds after 1 January 1970 UTC (Time.now's number).",
    ),
  },
});
