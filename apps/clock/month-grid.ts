// month-grid.ts — pure calendar-month math for Clock's mini calendar.
// Produces flat cell descriptors (7-column row-major: leading days from the
// previous month, the month itself, trailing days to round out the last
// week); view.ts maps them to widgets. Headless-importable (bun-test rule).

export interface MonthCell {
  label: string;
  /** A leading/trailing day from the adjacent month (rendered dimmed). */
  adjacent: boolean;
  /** This cell is today (year/month/day all match the given stamp). */
  today: boolean;
}

/** `stamp` is the view's `todayStamp` encoding: year*10000 + month*100 + day. */
export function buildMonthGrid(year: number, month: number, stamp: number): MonthCell[] {
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrev = new Date(year, month, 0).getDate();
  const cells: MonthCell[] = [];
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push({ label: String(daysInPrev - i), adjacent: true, today: false });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({
      label: String(d),
      adjacent: false,
      today: stamp === year * 10000 + month * 100 + d,
    });
  }
  const totalCells = firstDow + daysInMonth;
  const trailing = (7 - (totalCells % 7)) % 7;
  for (let d = 1; d <= trailing; d++) {
    cells.push({ label: String(d), adjacent: true, today: false });
  }
  return cells;
}
