/** Checked JSON records for tooling metadata; keep the original record and opaque fields.
 * @param {unknown} value
 * @param {string} label
 * @returns {Record<string, unknown>}
 */
export function jsonRecord(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
  return /** @type {Record<string, unknown>} */ (value);
}

/** @param {unknown} value @param {string} label @returns {string} */
export function jsonString(value, label) {
  if (typeof value !== "string") throw new TypeError(`${label} must be a string`);
  return value;
}

/** @param {unknown} value @param {string} label @returns {unknown[]} */
export function jsonArray(value, label) {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

/** @param {unknown} value @param {string} label @returns {string[]} */
export function jsonStrings(value, label) {
  const list = jsonArray(value, label);
  if (!list.every((item) => typeof item === "string"))
    throw new TypeError(`${label} must contain strings`);
  return list;
}
