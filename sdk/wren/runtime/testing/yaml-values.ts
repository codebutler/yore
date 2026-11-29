import { readYaml } from "../project-yaml.ts";

type MutableYamlValue = string | number | boolean | null | MutableYamlValue[] | MutableYamlRecord;
interface MutableYamlRecord {
  [key: string]: MutableYamlValue | undefined;
}

function isYamlValue(value: unknown): value is MutableYamlValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return true;
  if (Array.isArray(value)) return value.every(isYamlValue);
  return (
    typeof value === "object" &&
    Object.values(value).every((entry: unknown) => entry === undefined || isYamlValue(entry))
  );
}

/** Inspect serialized fixtures without replacing their mappings or property order.
 * Mutable fields also let tests deliberately construct invalid project records. */
export function yamlRecord(value: unknown): MutableYamlRecord {
  if (!isYamlValue(value) || value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected a YAML fixture mapping");
  return value;
}

export function yamlRecords(value: unknown): MutableYamlRecord[] {
  if (!Array.isArray(value)) throw new Error("Expected YAML fixture mappings");
  return value.map(yamlRecord);
}

export function readFixtureYaml(text: string): MutableYamlRecord {
  return yamlRecord(readYaml(text));
}
