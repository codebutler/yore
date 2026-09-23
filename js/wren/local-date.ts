// Date.now() / Date.fromEpoch(ms) (time.wren): one moment's local date and
// time as the fields the Wren Date reads. Pure, bun-tested.

export interface LocalDate {
  readonly year: number;
  /** 1 (January) to 12. */
  readonly month: number;
  readonly day: number;
  /** 0 (Sunday) to 6 (Saturday). */
  readonly weekday: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly millisecond: number;
  /** Milliseconds since 1 January 1970 UTC. */
  readonly epoch: number;
}

export function localDate(ms: number): LocalDate {
  const d = new Date(ms);
  return {
    year: d.getFullYear(),
    month: d.getMonth() + 1,
    day: d.getDate(),
    weekday: d.getDay(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds(),
    millisecond: d.getMilliseconds(),
    epoch: d.getTime(),
  };
}
