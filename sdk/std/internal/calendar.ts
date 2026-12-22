// Which year the desktop's clock (std/time) says it is. In a browser Yore's
// calendar reads 2003, whatever the visitor's says. Where Yore is the
// computer's own desktop its dates stand beside real files, mail and other
// programs, so the clock is the computer's.

const PINNED_YEAR = 2003;
let real = false;

/** The clock tells the computer's own date until the release. */
export function useComputerCalendar(): () => void {
  const before = real;
  real = true;
  return () => {
    real = before;
  };
}

/** The time now, in the desktop's year. */
export function calendarNow(): Date {
  const now = new Date();
  if (!real) now.setFullYear(PINNED_YEAR);
  return now;
}
