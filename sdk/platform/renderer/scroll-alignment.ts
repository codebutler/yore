/** Offset change needed to reveal one interval inside a scroll viewport. */
export function scrollAlignmentDelta(
  start: number,
  end: number,
  viewportStart: number,
  viewportEnd: number,
  alignment: "nearest" | "start" | "center" | "end",
): number {
  if (alignment === "start") return start - viewportStart;
  if (alignment === "end") return end - viewportEnd;
  if (alignment === "center") return (start + end - viewportStart - viewportEnd) / 2;
  if (start >= viewportStart && end <= viewportEnd) return 0;
  if (start < viewportStart && end > viewportEnd) return 0;
  const oversized = end - start > viewportEnd - viewportStart;
  if (start < viewportStart) return oversized ? end - viewportEnd : start - viewportStart;
  return oversized ? start - viewportStart : end - viewportEnd;
}
