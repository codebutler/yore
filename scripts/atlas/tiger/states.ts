// scripts/atlas/tiger/states.ts
// State FIPS codes → names, for the TIGER disc build (the archives are keyed
// by FIPS; a road's `state` and Find's highway rows use the name and its
// postal abbreviation, apps/atlas/states.ts). The 50 states and DC.

import { STATE_ABBR } from "../../../apps/atlas/states.ts";

export const STATE_NAMES: Readonly<Record<string, string>> = {
  "01": "Alabama",
  "02": "Alaska",
  "04": "Arizona",
  "05": "Arkansas",
  "06": "California",
  "08": "Colorado",
  "09": "Connecticut",
  "10": "Delaware",
  "11": "District of Columbia",
  "12": "Florida",
  "13": "Georgia",
  "15": "Hawaii",
  "16": "Idaho",
  "17": "Illinois",
  "18": "Indiana",
  "19": "Iowa",
  "20": "Kansas",
  "21": "Kentucky",
  "22": "Louisiana",
  "23": "Maine",
  "24": "Maryland",
  "25": "Massachusetts",
  "26": "Michigan",
  "27": "Minnesota",
  "28": "Mississippi",
  "29": "Missouri",
  "30": "Montana",
  "31": "Nebraska",
  "32": "Nevada",
  "33": "New Hampshire",
  "34": "New Jersey",
  "35": "New Mexico",
  "36": "New York",
  "37": "North Carolina",
  "38": "North Dakota",
  "39": "Ohio",
  "40": "Oklahoma",
  "41": "Oregon",
  "42": "Pennsylvania",
  "44": "Rhode Island",
  "45": "South Carolina",
  "46": "South Dakota",
  "47": "Tennessee",
  "48": "Texas",
  "49": "Utah",
  "50": "Vermont",
  "51": "Virginia",
  "53": "Washington",
  "54": "West Virginia",
  "55": "Wisconsin",
  "56": "Wyoming",
};

/** Every state FIPS code, sorted. */
export const ALL_STATES: readonly string[] = Object.keys(STATE_NAMES).sort();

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
