// How a sandboxed program's user reads the time: a choice of its own, so a
// test run writes the same times on every computer, and neither it nor a
// design preview changes the hours the user chose. Not imported by app code.

import { stub, type ServiceBinding } from "../bindings/define.ts";
import { TimeFormat } from "../generated/system/time-format/TimeFormat.ts";
import type { HourChoice } from "../../system/time-format.ts";
import {
  clockText,
  ENGLISH,
  type ClockText,
  type TimeReader,
} from "../../system/time-format/internal/clock-text.ts";

export interface TestTime {
  readonly binding: ServiceBinding<typeof TimeFormat>;
  /** The same writer, for the fakes that write times themselves (test-calendar.ts). */
  readonly text: ClockText;
  /** The hours it began with and no one listening (between tests). */
  reset(): void;
}

/** `reader` is what it begins with: a test run's reads English. */
export function createTestTime(reader: TimeReader = ENGLISH): TestTime {
  let chosen: HourChoice | null = null;
  const handlers = new Set<() => void>();
  const hours = () => chosen ?? reader.hours();
  const text = clockText({ hours, locale: () => reader.locale() });
  return {
    text,
    binding: stub(TimeFormat, {
      hourChoice: hours,
      setHourChoice: ({ choice }) => {
        const before = hours();
        chosen = choice;
        if (choice !== before) for (const handler of Array.from(handlers)) handler();
      },
      usesTwelveHours: () => text.usesTwelveHours(),
      timeText: ({ ms, options }) => text.timeText(ms, { seconds: options?.seconds ?? false }),
      dateTimeText: ({ ms }) => text.dateTimeText(ms),
      onHoursChange: ({ handler }, { signal }) => {
        const heard = () => {
          handler({});
        };
        handlers.add(heard);
        signal.addEventListener(
          "abort",
          () => {
            handlers.delete(heard);
            handler.release();
          },
          { once: true },
        );
      },
    }),
    reset() {
      chosen = null;
      handlers.clear();
    },
  };
}
