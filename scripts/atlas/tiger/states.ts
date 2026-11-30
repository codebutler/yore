// scripts/atlas/tiger/states.ts
// State FIPS codes, for the TIGER disc build (the archives are keyed
// by FIPS; a road's `state` and Find's highway rows use the name and its
// postal abbreviation, apps/atlas/states.ts).

import { STATE_ABBR, STATE_FIPS } from "../../../apps/atlas/states.ts";

/** State FIPS code → name (apps/atlas/states.ts, which the worker reads too). */
export const STATE_NAMES = STATE_FIPS;

/** The existing national builds cover the 50 states and DC. Territory builds use explicit FIPS codes. */
export const ALL_STATES: readonly string[] = Object.keys(STATE_NAMES)
  .filter((st) => Number(st) < 60)
  .sort();

/** A state's name; throws on a code that is not a state. */
export function stateName(fips: string): string {
  const n = STATE_NAMES[fips];
  if (n === undefined) throw new Error(`not a state FIPS code: ${JSON.stringify(fips)}`);
  return n;
}

/** A state's postal abbreviation ("09" → "CT"). */
export function stateAbbr(fips: string): string {
  const a = STATE_ABBR[stateName(fips)];
  if (a === undefined) throw new Error(`no postal abbreviation for ${fips}`);
  return a;
}

/** A state's FIPS code from its postal abbreviation, any case ("ct" → "09"); throws on one that is not a state's. */
export function stateFips(abbr: string): string {
  const up = abbr.toUpperCase();
  for (const st of Object.keys(STATE_NAMES)) if (stateAbbr(st) === up) return st;
  throw new Error(`not a state abbreviation: ${JSON.stringify(abbr)}`);
}

/** Expand "all" (the historic national coverage) alongside explicit territory codes. */
export function buildStates(selection: string): string[] {
  const states = new Set(selection.split(",").flatMap((st) => (st === "all" ? ALL_STATES : [st])));
  for (const st of states) stateName(st);
  return [...states];
}
