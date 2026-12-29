import { placeholder, type Placeholder } from "drizzle-orm";
import {
  prepareCachedQueryVariant,
  type DbQueryConnection,
} from "../connection.js";

const SQLITE_MAX_VARIABLE_NUMBER = 32_766;
const MAX_PREPARED_VALUES = 8;

type SqlScalar = string | number | null;
export type SqlScalarOrPlaceholder = SqlScalar | Placeholder;

interface BatchQuery<TRow> {
  all(): TRow[];
  prepare(): { all(params: Record<string, unknown>): TRow[] };
}

export function runBatchQuery<TRow>(
  db: DbQueryConnection,
  key: string,
  values: readonly SqlScalar[],
  build: (
    db: DbQueryConnection,
    values: readonly SqlScalarOrPlaceholder[],
  ) => BatchQuery<TRow>,
): TRow[] {
  if (values.length > MAX_PREPARED_VALUES) return build(db, values).all();
  return prepareCachedQueryVariant(db, `${key}:${values.length}`, (connection) =>
    build(
      connection,
      values.map((_, index) => placeholder(`v${index}`)),
    ).prepare(),
  ).all(
    Object.fromEntries(values.map((value, index) => [`v${index}`, value])),
  );
}

interface QueryInSqliteVariableBatchesArgs<TValue, TRow> {
  dedupeKey: (value: TValue) => string;
  fixedVariableCount: number;
  maximumValueCount?: number;
  queryBatch: (values: readonly TValue[]) => readonly TRow[];
  values: readonly TValue[];
  variableCountPerValue: number;
}

export function queryInSqliteVariableBatches<TValue, TRow>(
  args: QueryInSqliteVariableBatchesArgs<TValue, TRow>,
): TRow[] {
  const values = [
    ...new Map(
      args.values.map((value) => [args.dedupeKey(value), value]),
    ).values(),
  ];
  if (values.length === 0) {
    return [];
  }
  const variableBatchSize = Math.floor(
    (SQLITE_MAX_VARIABLE_NUMBER - args.fixedVariableCount) /
      args.variableCountPerValue,
  );
  const batchSize = Math.min(
    variableBatchSize,
    args.maximumValueCount ?? variableBatchSize,
  );
  if (batchSize < 1) {
    throw new Error("The fixed SQL variables exceed the SQLite limit");
  }

  const rows: TRow[] = [];
  for (let offset = 0; offset < values.length; offset += batchSize) {
    const batch = args.queryBatch(values.slice(offset, offset + batchSize));
    for (const row of batch) rows.push(row);
  }
  return rows;
}
