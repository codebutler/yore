/** @param {unknown} value @returns {value is Record<string,unknown>} */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param {string} text */
export function parseFactbookProfile(text) {
  /** @type {unknown} */
  const value = JSON.parse(text);
  if (!isRecord(value)) throw new TypeError("Expected a Factbook profile object");
  return value;
}

/** @param {unknown} value @param {string[]} path */
function textAt(value, path) {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) return null;
    current = current[key];
  }
  return typeof current === "string" ? current : null;
}

/** @param {unknown} profile */
export function countryName(profile) {
  return (
    textAt(profile, ["Government", "Country name", "conventional short form", "text"]) ||
    textAt(profile, ["Government", "Country name", "conventional long form", "text"]) ||
    null
  );
}

/** @param {unknown} profile */
export function internetCountryCode(profile) {
  return textAt(profile, ["Communications", "Internet country code", "text"]) || "";
}

/** Flatten leaf text and nested fields without treating other scalars as prose.
 * @param {unknown} value @returns {string} */
export function flattenField(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value !== "object") return "";
  if ("text" in value && typeof value.text === "string") return value.text;
  /** @type {[string,unknown][]} */
  const entries = Object.entries(value);
  return entries
    .map(([key, child]) => {
      const inner = flattenField(child);
      return inner ? `${key}: ${inner}` : "";
    })
    .filter(Boolean)
    .join("; ");
}
