// A calendar in memory for tests: Calendar.open hands the program a book over
// an engine of its own (testing.ts), so a test run never reads or changes the
// user's calendar, mails no invitation and asks nobody when they are free.
// The letters it would have sent are kept for the test. Not imported by app
// code.

import { stub, type ServiceBinding } from "../bindings/define.ts";
import { Calendar } from "../generated/lib/calendar/Calendar.ts";
import { bindings, wrapCalendarBook } from "../generated/lib/calendar/host.ts";
import { bookFor } from "../../lib/calendar/internal/book.ts";
import type { ClockText } from "../../system/time-format/internal/clock-text.ts";
import { memoryCalendar, type SentLetter } from "../../lib/calendar/internal/testing.ts";

/** One fake calendar. */
export interface TestCalendar {
  readonly binding: ServiceBinding<typeof Calendar>;
  /** The letters the program's calendar would have sent, oldest first. */
  sent(): readonly SentLetter[];
  /** Empty again (between tests). */
  reset(): void;
}

/** `now` reads the test's clock; `me` is the test's user, and `text` writes
 *  the times as the program's TimeFormat does. */
export function createTestCalendar(
  now: () => number,
  me: { pubkey: string; name: string },
  text: ClockText,
): TestCalendar {
  const memory = memoryCalendar(now, me, text);
  // The pure members (dayOf, periodTitle, …) are the real ones; only open
  // hands out a book over the memory engine.
  const real = bindings.find((binding) => binding.desc === Calendar) as
    | ServiceBinding<typeof Calendar>
    | undefined;
  if (!real) throw new Error("lib/calendar's generated binding is missing");
  return {
    binding: stub(Calendar, {
      ...real.impl,
      open: (_a, c) => wrapCalendarBook.wrap(bookFor(memory.core, c.signal)),
    }),
    sent: () => memory.sent(),
    reset: () => {
      memory.reset();
    },
  };
}
