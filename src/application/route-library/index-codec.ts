import type { IndexRow } from "./types";

export interface LibraryIndex {
  readonly version: string;
  readonly precision: number;
  readonly sources: readonly string[];
  readonly stateCounts: Readonly<Record<string, number>>;
  readonly rows: readonly IndexRow[];
}

export const INDEX_FORMAT = "columns-1";

const CARD_FIELDS = {
  id: true, n: true, k: true, t: true, q: true, mi: true, st: true,
  p: true, pp: true, bb: true, f: true, s: true, c: true, sf: true, o: true,
} satisfies Record<keyof IndexRow, true>;
const fields = Object.keys(CARD_FIELDS) as (keyof IndexRow)[];

type ColumnValue = IndexRow[keyof IndexRow] | null;
type IndexColumns = Readonly<Record<string, readonly ColumnValue[]>>;

/** Group like values together so gzip can match them across many more rides. */
export function encodeIndex({ rows, ...header }: LibraryIndex) {
  const columns = Object.fromEntries(
    fields.map((field) => [field, rows.map((row) => row[field] ?? null)]),
  );
  return { ...header, format: INDEX_FORMAT, columns };
}

export function decodeIndex(value: unknown): LibraryIndex | null {
  if (typeof value !== "object" || value === null) return null;
  const index = value as Record<string, unknown>;
  if (typeof index["version"] !== "string" || !Array.isArray(index["sources"])) return null;
  const header = {
    version: index["version"],
    precision: typeof index["precision"] === "number" ? index["precision"] : 5,
    sources: index["sources"] as readonly string[],
    stateCounts: (index["stateCounts"] ?? {}) as Readonly<Record<string, number>>,
  };
  if (index["format"] === undefined && Array.isArray(index["rows"])) return { ...header, rows: index["rows"] as readonly IndexRow[] };
  if (index["format"] !== INDEX_FORMAT || typeof index["columns"] !== "object" || index["columns"] === null) return null;
  const raw = index["columns"] as Record<string, unknown>;
  const ids = raw["id"];
  if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return null;
  if (!fields.every((field) => Array.isArray(raw[field]) && raw[field].length === ids.length)) return null;
  const columns = raw as IndexColumns;
  const rows = ids.map((_, position) => {
    const row: Partial<Record<keyof IndexRow, ColumnValue>> = {};
    for (const field of fields) {
      const entry = columns[field]![position];
      // JSON uses null to stand for the absent optional merged-credit field.
      if (field !== "o" || entry !== null) row[field] = entry;
    }
    return row as IndexRow;
  });
  return { ...header, rows };
}
