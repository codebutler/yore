/**
 * @param {string | null} header
 * @param {string | null} ifRange
 * @param {string} etag
 * @param {number} size
 * @returns {{ offset: number, length: number } | "unsatisfiable" | null}
 */
export function parseRange(header, ifRange, etag, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header || "");
  if (match && (match[1] || match[2]) && (!ifRange || ifRange === etag)) {
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    if (start > end) return "unsatisfiable";
    return { offset: start, length: end - start + 1 };
  }
  return null;
}
