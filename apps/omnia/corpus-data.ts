// The on-disc JSON corpus formats. Decoders retain the original arrays and
// records; malformed discs fail through the loaders' existing fallback paths.
import { isUnknownArray } from "../../sdk/std/array.ts";

export interface BucketIndexRow {
  id: string;
  title: string;
  bucket: string;
}
export interface DictionaryIndexRow {
  word: string;
  letter: string;
}
export interface ArticleRow {
  id: string;
  title: string;
  html?: string | null;
}
export interface DefinitionRow {
  word: string;
  def: string;
}
export type PostingShard = Partial<Record<string, [number, number][]>>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function rows<T>(value: unknown, valid: (row: unknown) => row is T): T[] {
  if (!isUnknownArray(value) || !value.every(valid))
    throw new TypeError("Invalid Omnia corpus rows");
  return value;
}
export function bucketIndex(value: unknown): BucketIndexRow[] {
  return rows(
    value,
    (row): row is BucketIndexRow =>
      record(row) &&
      typeof row.id === "string" &&
      typeof row.title === "string" &&
      typeof row.bucket === "string",
  );
}
export function dictionaryIndex(value: unknown): DictionaryIndexRow[] {
  return rows(
    value,
    (row): row is DictionaryIndexRow =>
      record(row) && typeof row.word === "string" && typeof row.letter === "string",
  );
}
export function articles(value: unknown): ArticleRow[] {
  return rows(
    value,
    (row): row is ArticleRow =>
      record(row) &&
      typeof row.id === "string" &&
      typeof row.title === "string" &&
      (row.html === undefined || row.html === null || typeof row.html === "string"),
  );
}
export function definitions(value: unknown): DefinitionRow[] {
  return rows(
    value,
    (row): row is DefinitionRow =>
      record(row) && typeof row.word === "string" && typeof row.def === "string",
  );
}
export function documentIds(value: unknown): string[] {
  return rows(value, (id): id is string => typeof id === "string");
}
function posting(value: unknown): value is [number, number] {
  return (
    isUnknownArray(value) &&
    value.length === 2 &&
    typeof value[0] === "number" &&
    typeof value[1] === "number"
  );
}
function postingList(value: unknown): value is [number, number][] {
  return isUnknownArray(value) && value.every(posting);
}
function isPostingShard(value: unknown): value is PostingShard {
  return record(value) && Object.values(value).every(postingList);
}
export function postingShard(value: unknown): PostingShard {
  if (!isPostingShard(value)) throw new TypeError("Invalid Omnia search shard");
  return value;
}
