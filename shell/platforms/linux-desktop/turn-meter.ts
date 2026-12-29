// What a turn of the desktop's loop was spent on. `YORE_TURN_DEBUG=1` logs
// every turn that lasted 50 ms or more (another number: that many), each part
// of it that took a millisecond, and how late the turn itself began.

export interface TurnMeter {
  /** The turn begins; it was due at `due`. */
  begin(due?: number): void;
  /** What went on since the last mark was `part`. */
  mark(part: string): void;
  end(): void;
}

export function createTurnMeter(options: {
  readonly over: number;
  readonly now: () => number;
  readonly log: (line: string) => void;
}): TurnMeter {
  const { over, now, log } = options;
  let began = 0;
  let last = 0;
  let late = 0;
  let parts = new Map<string, number>();
  return {
    begin(due) {
      began = last = now();
      late = due === undefined ? 0 : Math.max(0, began - due);
      parts = new Map();
    },
    mark(part) {
      const at = now();
      parts.set(part, (parts.get(part) ?? 0) + at - last);
      last = at;
    },
    end() {
      const took = now() - began;
      if (took < over && late < over) return;
      const spent = [...parts]
        .filter(([, ms]) => ms >= 1)
        .map(([part, ms]) => `${part} ${ms.toFixed(0)}`)
        .join(", ");
      const behind = late >= 1 ? `, begun ${late.toFixed(0)} late` : "";
      log(`[turn] ${took.toFixed(0)} ms${spent && ` (${spent})`}${behind}`);
    },
  };
}

/** The one `YORE_TURN_DEBUG` asks for. */
export function turnMeterOf(asked: string | undefined): TurnMeter | null {
  if (!asked) return null;
  const over = Number(asked);
  return createTurnMeter({
    over: over > 1 ? over : 50,
    now: () => performance.now(),
    log: (line) => {
      console.log(line);
    },
  });
}
