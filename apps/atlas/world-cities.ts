import { isUnknownArray } from "../../sdk/std/array.ts";

interface WorldCity {
  name: string;
  country: string;
  lon: number;
  lat: number;
  pop: number;
  cap: boolean;
}

function isCity(row: unknown): row is WorldCity {
  return (
    typeof row === "object" &&
    row !== null &&
    "name" in row &&
    typeof row.name === "string" &&
    "country" in row &&
    typeof row.country === "string" &&
    "lon" in row &&
    typeof row.lon === "number" &&
    "lat" in row &&
    typeof row.lat === "number" &&
    "pop" in row &&
    typeof row.pop === "number" &&
    "cap" in row &&
    typeof row.cap === "boolean"
  );
}

let cached: Promise<WorldCity[]> | undefined;
export function worldCities(): Promise<WorldCity[]> {
  return (cached ??= fetch(new URL("./world-cities.json", import.meta.url))
    .then(async (response) => {
      if (!response.ok) throw new Error("Cannot load Atlas world cities");
      const rows: unknown = await response.json();
      if (!isUnknownArray(rows) || !rows.every(isCity))
        throw new TypeError("Invalid Atlas world cities");
      return rows;
    })
    .catch((error: unknown) => {
      cached = undefined;
      throw error;
    }));
}
