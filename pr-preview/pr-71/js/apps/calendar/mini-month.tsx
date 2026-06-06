// Mini-month picker (port of v1 apps/calendar/sidebar.js renderMini). A compact
// month grid that browses its OWN month (prev/next) independent of the main
// view; clicking a day fires onPickDay to move the main view's focus. Pure render
// (today injected) — returns an inert ElementSpec.
import { Box, HStack, Text, Button } from "pc-ui";
import type { ElementSpec, StyleObject } from "pc-ui";
import { monthGridDays, sameDay, formatMonthYear, formatDateLong, WEEKDAY_SHORT } from "./date-util.ts";

const HEAD: StyleObject = { alignItems: "center", justifyContent: "space-between", marginBottom: "4px" };
const LABEL: StyleObject = { fontWeight: "bold", fontSize: "13px" };
const GRID: StyleObject = { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "1px" };
const DOW: StyleObject = { textAlign: "center", fontSize: "11px", color: "rgb(var(--c-fg) / 0.6)" };
const DAY: StyleObject = {
  fontSize: "12px",
  padding: "1px 0",
  textAlign: "center",
  lineHeight: "1.4",
  border: "1px solid transparent",
  cursor: "var(--cursor-pointer)",
  "&:hover": { background: "rgb(var(--c-accent) / 0.18)" },
};
const DAY_OUTSIDE: StyleObject = { color: "rgb(var(--c-fg) / 0.35)" };
const DAY_TODAY: StyleObject = { background: "rgb(var(--c-accent) / 0.18)", borderColor: "rgb(var(--c-accent) / 0.6)" };
const DAY_FOCUS: StyleObject = { outline: "1px solid rgb(var(--c-accent))", fontWeight: "bold" };

export interface MiniMonthProps {
  browsing: Date;
  focusDate: Date;
  today: Date;
  onPrev: () => void;
  onNext: () => void;
  onPickDay: (day: Date) => void;
}

export function renderMiniMonth(props: MiniMonthProps): ElementSpec {
  const days = monthGridDays(props.browsing);
  const browseMonth = props.browsing.getMonth();
  return (
    <Box style={{ fontSize: "12px" }} data-cal-mini="">
      <HStack style={HEAD}>
        <Button icon="px-chevron-left" iconOnly data-cal-mini-prev="" onClick={props.onPrev} />
        <Text style={LABEL} data-cal-mini-label="">{formatMonthYear(props.browsing)}</Text>
        <Button icon="px-chevron-right" iconOnly data-cal-mini-next="" onClick={props.onNext} />
      </HStack>
      <Box style={GRID}>
        {WEEKDAY_SHORT.map((lbl) => <Text style={DOW}>{lbl}</Text>)}
        {days.map((day) => {
          const outside = day.getMonth() !== browseMonth;
          const isToday = sameDay(day, props.today);
          const isFocus = sameDay(day, props.focusDate);
          const spec = (
            <Box
              style={{ ...DAY, ...(outside ? DAY_OUTSIDE : {}), ...(isToday ? DAY_TODAY : {}), ...(isFocus ? DAY_FOCUS : {}) }}
              data-cal-mini-day=""
              onClick={() => props.onPickDay(new Date(day))}
            >{String(day.getDate())}</Box>
          );
          spec.host = { ...spec.host, tooltip: { text: formatDateLong(day) } }; // v1 sidebar.js cell.title
          return spec;
        })}
      </Box>
    </Box>
  );
}
