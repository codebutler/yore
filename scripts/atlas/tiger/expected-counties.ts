// scripts/atlas/tiger/expected-counties.ts
// The counties each TIGER release must hold, state by state, so a mirror
// or a build never goes on with a state the archive left empty or short.
// Headless and dependency-free.
//
// The baseline is the county set every release from 2002 to 2006 has
// (identical in the 2002, 2003, 2005 and 2006 mirrors: 3,141 county
// archives, one per county or county equivalent). Every other release is
// that set plus and minus the county changes below, each one verified
// against that release's own listing (the UChicago Data Mirror for 1992
// and 2000, the mirrors for 1999) and against the dated change it
// reflects. A county that existed when a release was made but whose
// archive is not on the Census archive (1999 Nebraska, 31137–31185: the
// release's own counts31.txt lists them, but the Census and UChicago
// listings stop at 31135, and so do the Wayback Machine's captures of
// www2.census.gov's TIGER1999/NE/) is NOT a change: it is a hole in the
// source. Such holes are listed apart, in `ARCHIVE_GAPS`, each with its
// reason; the guard lets exactly those counties be missing and still fails
// on any other, and a build records the gap it shipped with (`<iso>.json`
// `counts.archiveGaps`).

import type { SourceYear } from "./sources.ts";

/** Every county (three-digit FIPS) of the 2002–2006 releases, by state FIPS. */
const BASELINE: Record<string, string> = {
  "01": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133",
  "02": "013 016 020 050 060 068 070 090 100 110 122 130 150 164 170 180 185 188 201 220 232 240 261 270 280 282 290",
  "04": "001 003 005 007 009 011 012 013 015 017 019 021 023 025 027",
  "05": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149",
  "06": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115",
  "08": "001 003 005 007 009 011 013 014 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125",
  "09": "001 003 005 007 009 011 013 015",
  "10": "001 003 005",
  "11": "001",
  "12": "001 003 005 007 009 011 013 015 017 019 021 023 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 086 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133",
  "13": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197 199 201 205 207 209 211 213 215 217 219 221 223 225 227 229 231 233 235 237 239 241 243 245 247 249 251 253 255 257 259 261 263 265 267 269 271 273 275 277 279 281 283 285 287 289 291 293 295 297 299 301 303 305 307 309 311 313 315 317 319 321",
  "15": "001 003 005 007 009",
  "16": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087",
  "17": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197 199 201 203",
  "18": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183",
  "19": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197",
  "20": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197 199 201 203 205 207 209",
  "21": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197 199 201 203 205 207 209 211 213 215 217 219 221 223 225 227 229 231 233 235 237 239",
  "22": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127",
  "23": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031",
  "24": "001 003 005 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 510",
  "25": "001 003 005 007 009 011 013 015 017 019 021 023 025 027",
  "26": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165",
  "27": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173",
  "28": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163",
  "29": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 186 187 189 195 197 199 201 203 205 207 209 211 213 215 217 219 221 223 225 227 229 510",
  "30": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111",
  "31": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185",
  "32": "001 003 005 007 009 011 013 015 017 019 021 023 027 029 031 033 510",
  "33": "001 003 005 007 009 011 013 015 017 019",
  "34": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041",
  "35": "001 003 005 006 007 009 011 013 015 017 019 021 023 025 027 028 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061",
  "36": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123",
  "37": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197 199",
  "38": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105",
  "39": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175",
  "40": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153",
  "41": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071",
  "42": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133",
  "44": "001 003 005 007 009",
  "45": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091",
  "46": "003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 135 137",
  "47": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189",
  "48": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 189 191 193 195 197 199 201 203 205 207 209 211 213 215 217 219 221 223 225 227 229 231 233 235 237 239 241 243 245 247 249 251 253 255 257 259 261 263 265 267 269 271 273 275 277 279 281 283 285 287 289 291 293 295 297 299 301 303 305 307 309 311 313 315 317 319 321 323 325 327 329 331 333 335 337 339 341 343 345 347 349 351 353 355 357 359 361 363 365 367 369 371 373 375 377 379 381 383 385 387 389 391 393 395 397 399 401 403 405 407 409 411 413 415 417 419 421 423 425 427 429 431 433 435 437 439 441 443 445 447 449 451 453 455 457 459 461 463 465 467 469 471 473 475 477 479 481 483 485 487 489 491 493 495 497 499 501 503 505 507",
  "49": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057",
  "50": "001 003 005 007 009 011 013 015 017 019 021 023 025 027",
  "51": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 036 037 041 043 045 047 049 051 053 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 125 127 131 133 135 137 139 141 143 145 147 149 153 155 157 159 161 163 165 167 169 171 173 175 177 179 181 183 185 187 191 193 195 197 199 510 515 520 530 540 550 570 580 590 595 600 610 620 630 640 650 660 670 678 680 683 685 690 700 710 720 730 735 740 750 760 770 775 790 800 810 820 830 840",
  "53": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077",
  "54": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109",
  "55": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 055 057 059 061 063 065 067 069 071 073 075 077 078 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141",
  "56": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045",
  // Territory county equivalents in the configured Census releases (see docs/atlas-territories.md).
  "60": "010 020 030 040 050",
  "66": "010",
  "69": "085 100 110 120",
  "72": "001 003 005 007 009 011 013 015 017 019 021 023 025 027 029 031 033 035 037 039 041 043 045 047 049 051 053 054 055 057 059 061 063 065 067 069 071 073 075 077 079 081 083 085 087 089 091 093 095 097 099 101 103 105 107 109 111 113 115 117 119 121 123 125 127 129 131 133 135 137 139 141 143 145 147 149 151 153",
  "78": "010 020 030",
};

/** A county a release has that the baseline does not (`add`), or lacks that it has (`remove`). */
export interface CountyChange {
  county: string;
  change: "add" | "remove";
  why: string;
}

const DENALI: CountyChange = {
  county: "02068",
  change: "remove",
  why: "Denali Borough, AK, was incorporated in December 1990, after the 1990 census the 1992 release maps",
};
const SKAGWAY_YAKUTAT: CountyChange[] = [
  {
    county: "02231",
    change: "add",
    why: "Skagway-Yakutat-Angoon Census Area, AK, split in 1992 into Skagway-Hoonah-Angoon and Yakutat",
  },
  {
    county: "02232",
    change: "remove",
    why: "Skagway-Hoonah-Angoon Census Area, AK, formed in 1992",
  },
  { county: "02282", change: "remove", why: "Yakutat City and Borough, AK, formed in 1992" },
];
const BROOMFIELD: CountyChange = {
  county: "08014",
  change: "remove",
  why: "Broomfield County, CO, was created in November 2001",
};
const CLIFTON_FORGE: CountyChange = {
  county: "51560",
  change: "add",
  why: "Clifton Forge city, VA, became a town in Alleghany County in July 2001",
};

/** Alaska's census areas created in 2007 (from Skagway-Hoonah-Angoon), first filed by the 2008 release. */
const ALASKA_2007_ADDS: CountyChange[] = [
  { county: "02105", change: "add", why: "Hoonah-Angoon Census Area, AK, was created in 2007" },
  { county: "02230", change: "add", why: "Skagway Municipality, AK, was created in 2007" },
];
/** Alaska's census areas created in 2008, first filed by the 2009 release. */
const ALASKA_2008_ADDS: CountyChange[] = [
  { county: "02195", change: "add", why: "Petersburg Census Area, AK, was created in 2008" },
  {
    county: "02198",
    change: "add",
    why: "Prince of Wales-Hyder Census Area, AK, was created in 2008",
  },
  { county: "02275", change: "add", why: "Wrangell City and Borough, AK, was created in 2008" },
];

/** The census area split in 2007, gone from the 2008 release's current geography. */
const SKAGWAY_HOONAH_ANGOON_SPLIT: CountyChange = {
  county: "02232",
  change: "remove",
  why: "Skagway-Hoonah-Angoon Census Area, AK, was split in 2007 into Skagway Municipality and Hoonah-Angoon",
};
/** The census areas split in 2008, gone from the 2009 release's current geography. */
const PRINCE_OF_WALES_SPLIT: CountyChange = {
  county: "02201",
  change: "remove",
  why: "Prince of Wales-Outer Ketchikan Census Area, AK, was split in 2008 into Prince of Wales-Hyder and Ketchikan Gateway",
};
const WRANGELL_PETERSBURG_SPLIT: CountyChange = {
  county: "02280",
  change: "remove",
  why: "Wrangell-Petersburg Census Area, AK, was split in 2008 into Wrangell City and Borough and Petersburg Census Area",
};

/** Alaska's census areas as of the 2009 and 2010 releases: three split in 2007 and 2008. */
const ALASKA_2010: CountyChange[] = [
  PRINCE_OF_WALES_SPLIT,
  SKAGWAY_HOONAH_ANGOON_SPLIT,
  WRANGELL_PETERSBURG_SPLIT,
  ...ALASKA_2007_ADDS,
  ...ALASKA_2008_ADDS,
];

const BEDFORD: CountyChange = {
  county: "51515",
  change: "remove",
  why: "Bedford city, VA, became a town in Bedford County in July 2013",
};
/** The two renamed county equivalents of 2015. */
const RENAMES_2015: CountyChange[] = [
  {
    county: "46113",
    change: "remove",
    why: "Shannon County, SD, was renamed Oglala Lakota County (46102) in 2015",
  },
  { county: "46102", change: "add", why: "Oglala Lakota County, SD, took this code in 2015" },
  {
    county: "02270",
    change: "remove",
    why: "Wade Hampton Census Area, AK, was renamed Kusilvak Census Area (02158) in 2015",
  },
  { county: "02158", change: "add", why: "Kusilvak Census Area, AK, took this code in 2015" },
];
const VALDEZ_CORDOVA: CountyChange[] = [
  {
    county: "02261",
    change: "remove",
    why: "Valdez-Cordova Census Area, AK, was split in 2019 into Chugach and Copper River",
  },
  { county: "02063", change: "add", why: "Chugach Census Area, AK, was created in 2019" },
  { county: "02066", change: "add", why: "Copper River Census Area, AK, was created in 2019" },
];

/** 2015–2019: the 2010 set less Bedford, with the 2015 renames (the 2019 release predates the Valdez-Cordova split). */
const COUNTIES_2015: CountyChange[] = [...ALASKA_2010, BEDFORD, ...RENAMES_2015];
const COUNTIES_2020: CountyChange[] = [...COUNTIES_2015, ...VALDEZ_CORDOVA];

/** Connecticut's eight counties, replaced as county equivalents by its nine planning regions from the 2022 release. */
const CT_PLANNING_REGIONS: CountyChange[] = [
  ...["001", "003", "005", "007", "009", "011", "013", "015"].map(
    (c): CountyChange => ({
      county: `09${c}`,
      change: "remove",
      why: "Connecticut's counties gave way to its nine planning regions as county equivalents in the 2022 release (Federal Register, June 6, 2022)",
    }),
  ),
  ...["110", "120", "130", "140", "150", "160", "170", "180", "190"].map(
    (c): CountyChange => ({
      county: `09${c}`,
      change: "add",
      why: "a Connecticut planning region, a county equivalent from the 2022 release",
    }),
  ),
];
const COUNTIES_2022: CountyChange[] = [...COUNTIES_2020, ...CT_PLANNING_REGIONS];

const COUNTIES_1990_1992: readonly CountyChange[] = [
  DENALI,
  ...SKAGWAY_YAKUTAT,
  BROOMFIELD,
  {
    county: "12025",
    change: "add",
    why: "Dade County, FL, was renumbered 12086 (Miami-Dade) in 1997",
  },
  { county: "12086", change: "remove", why: "Miami-Dade County, FL, took this code in 1997" },
  {
    county: "30113",
    change: "add",
    why: "Yellowstone National Park, MT, was absorbed into Gallatin and Park counties in 1997",
  },
  CLIFTON_FORGE,
  {
    county: "51780",
    change: "add",
    why: "South Boston city, VA, became a town in Halifax County in 1995",
  },
];

/** Each release's departures from the baseline (none for 2002–2006). Only the years with a row have counties. */
export const COUNTY_CHANGES: Partial<Record<SourceYear, readonly CountyChange[]>> = {
  1990: COUNTIES_1990_1992,
  1992: COUNTIES_1990_1992,
  1999: [BROOMFIELD, CLIFTON_FORGE],
  2000: [BROOMFIELD, CLIFTON_FORGE],
  2001: [BROOMFIELD, CLIFTON_FORGE],
  2002: [],
  2003: [],
  2004: [],
  2005: [],
  2006: [],
  // A shapefile year's county is one with an EDGES file. 2007–2009 keep a
  // directory for Clifton Forge city (51560), and 2008 and 2009 for each
  // Alaska census area split since, but those directories hold only the
  // Census 2000 layers (`bg00`, `cousub00`, `tabblock00`, `tract00`,
  // `vtd00`): no EDGES, FACES, FEATNAMES or ADDR. Their current geography is
  // the baseline's (2007, which has no Clifton Forge since 2001) and the new
  // areas' (2008, 2009). Read from every state's UChicago listing.
  2007: [],
  2008: [SKAGWAY_HOONAH_ANGOON_SPLIT, ...ALASKA_2007_ADDS],
  2009: ALASKA_2010,
  2010: ALASKA_2010,
  2011: ALASKA_2010,
  2012: ALASKA_2010,
  2013: ALASKA_2010,
  2014: [...ALASKA_2010, BEDFORD],
  2015: COUNTIES_2015,
  2016: COUNTIES_2015,
  2017: COUNTIES_2015,
  2018: COUNTIES_2015,
  2019: COUNTIES_2015,
  2020: COUNTIES_2020,
  2021: COUNTIES_2020,
  2022: COUNTIES_2022,
  2023: COUNTIES_2022,
  2024: COUNTIES_2022,
  2025: COUNTIES_2022,
  2026: COUNTIES_2022,
};

/** A release's county changes (`COUNTY_CHANGES`); throws for a year with no row. */
export function countyChanges(year: SourceYear): readonly CountyChange[] {
  const c = COUNTY_CHANGES[year];
  if (c === undefined) throw new Error(`TIGER ${String(year)} has no county table row`);
  return c;
}

/** Counties a release had that no surviving copy of it holds, so its disc ships without them. */
export interface ArchiveGap {
  year: SourceYear;
  state: string;
  /** Five-digit FIPS, sorted. */
  counties: readonly string[];
  why: string;
}

/** Every known archive gap. Only the owner rules one in; never a guess. */
export const ARCHIVE_GAPS: readonly ArchiveGap[] = [
  {
    year: 1999,
    state: "31",
    // 31137–31185, every odd code: western and southern Nebraska.
    counties: Array.from({ length: 25 }, (_, i) => `31${String(137 + 2 * i)}`),
    why: "Missing from every surviving copy of the 1999 release (Census, UChicago, Wayback); the release's counts31.txt lists them.",
  },
];

/** The counties of state `st` a release may lack (its archive gap), sorted. */
export function archiveGap(year: SourceYear, st: string): string[] {
  return ARCHIVE_GAPS.filter((g) => g.year === year && g.state === st)
    .flatMap((g) => g.counties)
    .sort();
}

/** The counties (five-digit FIPS, sorted) a release must hold for state `st`. */
export function expectedCounties(year: SourceYear, st: string): string[] {
  const base = BASELINE[st];
  if (base === undefined) throw new Error(`no expected counties for state ${st}`);
  const set = new Set(base.split(" ").map((c) => st + c));
  for (const ch of countyChanges(year)) {
    if (!ch.county.startsWith(st)) continue;
    if (ch.change === "add") set.add(ch.county);
    else set.delete(ch.county);
  }
  return [...set].sort();
}

/**
 * Throws unless `found` (a state's county archives as listed, five-digit
 * FIPS) is exactly the release's expected set for that state: an empty or
 * short state names each missing county (a county in the release's
 * `ARCHIVE_GAPS` may be missing, and no other); a county the table does not
 * know names itself, so the table is reasoned about, never guessed.
 */
export function checkStateCounties(
  year: SourceYear,
  st: string,
  found: readonly string[],
  where: string,
): void {
  const want = expectedCounties(year, st);
  const have = new Set(found);
  const gap = new Set(archiveGap(year, st));
  const missing = want.filter((c) => !have.has(c) && !gap.has(c));
  const unknown = [...have].filter((c) => !want.includes(c)).sort();
  if (!missing.length && !unknown.length) return;
  const parts = [
    `${String(year)} ${st}: ${where} has ${String(have.size)} of ${String(want.length)} county archives${gap.size ? ` (${String(gap.size)} a known archive gap)` : ""}`,
  ];
  if (missing.length) parts.push(`missing ${missing.join(", ")}`);
  if (unknown.length) parts.push(`not expected in this release: ${unknown.join(", ")}`);
  throw new Error(parts.join("; "));
}
