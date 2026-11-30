// The JSON map/disc boundary. Keep accepted data and extra metadata in place;
// only the fields the renderer reads are admitted here.
import type { StreetName } from "./search-index.ts";
import { isUnknownArray } from "../../sdk/std/array.ts";

export type Position = [number, number, ...number[]];
export type MapBounds = [number, number, number, number];
export interface RingGeom {
  rings: Position[][];
}
export interface LineGeom {
  pts: Position[];
}
export interface RoadGeom extends LineGeom {
  cls?: string;
  /** Built-in map: route number or name, "I"/"US"/"S"/"O"/"F" level, NE type. */
  name?: string;
  lvl?: string;
  type?: string;
}
/** A built-in map town (us.json `towns`): the denser place list. */
export interface TownGeom {
  lon: number;
  lat: number;
  name: string;
  state: string;
  pop?: number;
  /** 0 (biggest) to 8. */
  rank?: number;
}
export interface CityGeom {
  lon: number;
  lat: number;
  name: string;
  state?: string;
  pop: number;
  cap?: boolean | number;
}
export interface WorldLayer {
  land: RingGeom[];
  countries: RingGeom[];
  lakes: RingGeom[];
  rivers: LineGeom[];
}
export interface BaseMapJson {
  bbox: MapBounds;
  states: RingGeom[];
  lakes: RingGeom[];
  roads: RoadGeom[];
  cities: CityGeom[];
  towns?: TownGeom[];
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function arrayOf<T>(value: unknown, valid: (item: unknown) => item is T): value is T[] {
  if (!isUnknownArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!valid(value[index])) return false;
  return true;
}
function numeric(value: unknown): value is number {
  return typeof value === "number";
}
function position(value: unknown): value is Position {
  return arrayOf(value, numeric) && value.length >= 2;
}
function ring(value: unknown): value is Position[] {
  return arrayOf(value, position);
}
function isRingGeom(value: unknown): value is RingGeom {
  return record(value) && arrayOf(value.rings, ring);
}
function isLineGeom(value: unknown): value is LineGeom {
  return record(value) && arrayOf(value.pts, position);
}
function optionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}
function isRoadGeom(value: unknown): value is RoadGeom {
  return (
    isLineGeom(value) &&
    (!("cls" in value) || value.cls === undefined || typeof value.cls === "string") &&
    (!("name" in value) || optionalString(value.name)) &&
    (!("lvl" in value) || optionalString(value.lvl)) &&
    (!("type" in value) || optionalString(value.type))
  );
}
function isTownGeom(value: unknown): value is TownGeom {
  return (
    record(value) &&
    numeric(value.lon) &&
    numeric(value.lat) &&
    typeof value.name === "string" &&
    typeof value.state === "string" &&
    (value.pop === undefined || numeric(value.pop)) &&
    (value.rank === undefined || numeric(value.rank))
  );
}
function isCityGeom(value: unknown): value is CityGeom {
  return (
    record(value) &&
    numeric(value.lon) &&
    numeric(value.lat) &&
    typeof value.name === "string" &&
    (value.state === undefined || typeof value.state === "string") &&
    numeric(value.pop) &&
    (value.cap === undefined || typeof value.cap === "boolean" || numeric(value.cap))
  );
}
function isBounds(value: unknown): value is MapBounds {
  return arrayOf(value, numeric) && value.length === 4;
}
function checkedRows<T>(value: unknown, valid: (row: unknown) => row is T): T[] {
  if (!arrayOf(value, valid)) throw new TypeError("Invalid Atlas geometry rows");
  return value;
}
export function ringGeometries(value: unknown): RingGeom[] {
  return checkedRows(value, isRingGeom);
}
export function roadGeometries(value: unknown): RoadGeom[] {
  return checkedRows(value, isRoadGeom);
}
export function cityGeometries(value: unknown): CityGeom[] {
  return checkedRows(value, isCityGeom);
}
export function mapBounds(value: unknown): MapBounds {
  if (!isBounds(value)) throw new TypeError("Invalid Atlas map bounds");
  return value;
}
export function mapMetadata(value: unknown): Record<string, unknown> {
  if (!record(value)) throw new TypeError("Invalid Atlas disc metadata");
  return value;
}
export function layerFlags(value: unknown): Record<string, unknown> {
  return value ? mapMetadata(value) : {};
}
export function tilePath(value: unknown, fallback: string): string {
  const path = value || fallback;
  if (typeof path !== "string") throw new TypeError("Invalid Atlas tile path");
  return path;
}
function isBaseMap(value: unknown): value is BaseMapJson {
  return (
    record(value) &&
    isBounds(value.bbox) &&
    arrayOf(value.states, isRingGeom) &&
    arrayOf(value.lakes, isRingGeom) &&
    arrayOf(value.roads, isRoadGeom) &&
    arrayOf(value.cities, isCityGeom) &&
    (value.towns === undefined || arrayOf(value.towns, isTownGeom))
  );
}
export function baseMap(value: unknown): BaseMapJson {
  if (!isBaseMap(value)) throw new TypeError("Invalid Atlas base map");
  return value;
}
function isWorldLayer(value: unknown): value is WorldLayer {
  return (
    record(value) &&
    arrayOf(value.land, isRingGeom) &&
    arrayOf(value.countries, isRingGeom) &&
    arrayOf(value.lakes, isRingGeom) &&
    arrayOf(value.rivers, isLineGeom)
  );
}
export function worldLayer(value: unknown): WorldLayer {
  if (!isWorldLayer(value)) throw new TypeError("Invalid Atlas world map");
  return value;
}

/** The independent name index on a regional street disc. */
export function readStreetNames(value: unknown): StreetName[] {
  const coord = (n: unknown, limit: number): n is number =>
    typeof n === "number" && Math.abs(n) <= limit;
  const valid = (r: unknown): r is StreetName => {
    if (
      !record(r) ||
      typeof r.name !== "string" ||
      !r.name.trim() ||
      typeof r.district !== "string" ||
      !coord(r.lon, 180) ||
      !coord(r.lat, 90) ||
      !isUnknownArray(r.extent) ||
      r.extent.length !== 4
    )
      return false;
    const [w, s, e, n] = r.extent;
    return (
      coord(w, 180) &&
      coord(e, 180) &&
      coord(s, 90) &&
      coord(n, 90) &&
      w <= r.lon &&
      r.lon <= e &&
      s <= r.lat &&
      r.lat <= n
    );
  };
  if (!arrayOf(value, valid)) throw new Error("Invalid regional street name index");
  return value;
}
