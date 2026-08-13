// bw-strace.ts — strace-shaped chronolog for BoxedWine launches (#870 / #859).
// Every host-facing op (and Wine debug lines piped through print/printErr) is
// one record: t, side, op(args) = result <dt>. Dump with yoreBwStrace.dump().
// DOM-free leaf; bun-tested.

export type StraceSide = "main" | "worker" | "wine";

export interface StraceRec {
  /** ms since begin() */
  t: number;
  side: StraceSide;
  op: string;
  args: string;
  result?: string;
  /** wall ms spent inside the op (blocking time) */
  dt?: number;
}

const MAX_EVENTS = 8000;

export interface BwStrace {
  begin(label?: string): void;
  /** Absolute ms used as t0; for rebasing worker stamps. */
  t0(): number;
  rec(partial: Omit<StraceRec, "t"> & { t?: number }): StraceRec;
  events(): readonly StraceRec[];
  /** Last n formatted lines (default 1). */
  tail(n?: number): string;
  /** Full pasteable dump. */
  dump(): string;
  clear(): void;
  /** Optional: called after each rec (throttled by caller for UI). */
  onRec?: (line: string, rec: StraceRec) => void;
}

function formatRec(r: StraceRec, dMs?: number): string {
  const t = r.t.toFixed(1).padStart(8, " ");
  const side = r.side.padEnd(6, " ");
  const call = r.args ? `${r.op}(${r.args})` : `${r.op}()`;
  const res = r.result != null && r.result !== "" ? ` = ${r.result}` : "";
  const dt = r.dt != null && Number.isFinite(r.dt) ? ` <${r.dt.toFixed(1)}ms>` : "";
  const gap = dMs != null && Number.isFinite(dMs) ? ` Δ${dMs.toFixed(0)}ms` : "";
  return `${t} ${side} ${call}${res}${dt}${gap}`;
}

function consoleMirror(): boolean {
  try {
    const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } })
      .localStorage;
    return ls?.getItem("yore.wine.strace") === "1";
  } catch {
    return false;
  }
}

export function createBwStrace(): BwStrace {
  let t0 = 0;
  let label = "";
  const events: StraceRec[] = [];
  let begun = false;

  const api: BwStrace = {
    begin(l = "boxedwine") {
      t0 = performance.now();
      label = l;
      begun = true;
      events.length = 0;
      api.rec({ side: "main", op: "begin", args: `label=${l}` });
    },
    t0: () => t0,
    rec(partial) {
      if (!begun) {
        t0 = performance.now();
        begun = true;
      }
      const rec: StraceRec = {
        t: partial.t != null ? partial.t : performance.now() - t0,
        side: partial.side,
        op: partial.op,
        args: partial.args ?? "",
        result: partial.result,
        dt: partial.dt,
      };
      events.push(rec);
      if (events.length > MAX_EVENTS) events.splice(0, events.length - MAX_EVENTS);
      const prev = events.length >= 2 ? events[events.length - 2] : undefined;
      const gap = prev ? rec.t - prev.t : 0;
      const line = formatRec(rec, gap);
      if (consoleMirror()) console.log(`[bw-strace] ${line}`);
      try {
        api.onRec?.(line, rec);
      } catch {
        /* ignore UI errors */
      }
      return rec;
    },
    events: () => events,
    tail(n = 1) {
      const slice = events.slice(Math.max(0, events.length - n));
      return slice.map(formatRec).join("\n");
    },
    dump() {
      const head = `# yoreBwStrace dump label=${label || "?"} events=${events.length} t0_ms=${t0.toFixed(1)}`;
      const lines = events.map((e, i) => formatRec(e, i > 0 ? e.t - events[i - 1]!.t : 0));
      return [head, ...lines].join("\n");
    },
    clear() {
      events.length = 0;
      begun = false;
      label = "";
    },
  };
  return api;
}

export type YoreBwStraceGlobal = {
  dump: () => string;
  tail: (n?: number) => string;
  events: () => readonly StraceRec[];
  clear: () => void;
};

/** Install / refresh the page-global dump handle (main thread only). */
export function installBwStraceGlobal(trace: BwStrace): void {
  const g = globalThis as unknown as { yoreBwStrace?: YoreBwStraceGlobal };
  g.yoreBwStrace = {
    dump: () => trace.dump(),
    tail: (n) => trace.tail(n),
    events: () => trace.events(),
    clear: () => trace.clear(),
  };
}

export function formatStraceRec(r: StraceRec): string {
  return formatRec(r);
}
