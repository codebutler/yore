/** Decode the legacy CLI wrapper shapes used by the probe runners. Payloads
 * remain unknown so each consumer validates the fields its oracle reads. */
export function unwrapAgentBrowserResponse(raw: string): unknown {
  let value: unknown = JSON.parse(raw);
  if (value !== null && typeof value === "object" && "success" in value && value.success === false)
    throw new Error(JSON.stringify(value));
  for (let depth = 0; depth < 4 && value !== null && typeof value === "object"; depth++) {
    if (Object.hasOwn(value, "data") && "data" in value) value = value.data;
    else if (Object.hasOwn(value, "result") && "result" in value) value = value.result;
    else break;
  }
  return value;
}
