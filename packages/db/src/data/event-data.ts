import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import type Database from "better-sqlite3";
import { sql, type SQL } from "drizzle-orm";
import { events } from "../schema.js";

const PACKED_DATA_PREFIX = '{"$packed"';
const MIN_PACKED_DATA_BYTES = 2_048;
const MAX_SKELETON_STRING_CHARS = 160;
const MIN_SAVED_FRACTION = 0.25;
const MIN_DICTIONARY_BYTES = 16_384;

export interface PackedEventData {
  dictionary: { content: Buffer; id: number | null } | null;
  payload: Buffer;
  skeleton: string;
}

export const packableEventDataSql = sql`octet_length(data) > ${MIN_PACKED_DATA_BYTES}
  AND type <> 'provider.env-resolved'
  AND substr(data, 1, ${sql.raw(String(PACKED_DATA_PREFIX.length))}) <> ${sql.raw(`'${PACKED_DATA_PREFIX}'`)}`;

const unpackedPayload = sql.raw(
  "bb_unpack_event_data(payload, (SELECT content FROM event_payload_dictionaries WHERE id = dictionary_id))",
);

function isPacked(data: SQL): SQL {
  return sql`substr(${data}, 1, ${sql.raw(String(PACKED_DATA_PREFIX.length))}) = ${sql.raw(`'${PACKED_DATA_PREFIX}'`)}`;
}

export function unpackedEventDataSql(source: {
  data: SQL;
  id: SQL;
}): SQL<string> {
  return sql<string>`CASE WHEN ${isPacked(source.data)} THEN (SELECT ${unpackedPayload} FROM event_payloads WHERE event_id = ${source.id}) ELSE ${source.data} END`;
}

export function transformedEventDataSql(
  source: { data: SQL; id: SQL },
  transform: (data: SQL) => SQL,
): SQL<string> {
  return sql<string>`CASE WHEN ${isPacked(source.data)} THEN (
    SELECT ${transform(sql.raw("unpacked_event.value"))} FROM (
      SELECT ${unpackedPayload} AS value FROM event_payloads
      WHERE event_id = ${source.id} LIMIT 1
    ) AS unpacked_event
  ) ELSE ${transform(source.data)} END`;
}

export const eventData = unpackedEventDataSql({
  data: sql`${events.data}`,
  id: sql`${events.id}`,
});

function unpack(payload: Buffer, dictionary: Buffer | null): string {
  return zstdDecompressSync(
    payload,
    dictionary === null ? {} : { dictionary: zstdDecompressSync(dictionary) },
  ).toString("utf8");
}

export function registerEventDataSqlFunctions(sqlite: Database.Database): void {
  sqlite.function(
    "bb_unpack_event_data",
    { deterministic: true },
    (payload: unknown, dictionary: unknown) => {
      if (!Buffer.isBuffer(payload))
        throw new Error("Packed event data has no payload");
      return unpack(payload, Buffer.isBuffer(dictionary) ? dictionary : null);
    },
  );
}

function shortenStrings(value: unknown): unknown {
  if (typeof value === "string")
    return value.slice(0, MAX_SKELETON_STRING_CHARS);
  if (Array.isArray(value)) return value.map(shortenStrings);
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, shortenStrings(entry)]),
    );
  return value;
}

function sharesProviderPrompt(data: string): boolean {
  return (
    data.length > MIN_DICTIONARY_BYTES &&
    data.includes('"rawType":"sdk/message_') &&
    data.includes('"role":"system"')
  );
}

function compress(
  raw: Buffer,
  data: string,
  latestDictionary: () => { content: Buffer; id: number } | null,
): Pick<PackedEventData, "dictionary" | "payload"> {
  const alone = zstdCompressSync(raw);
  if (!sharesProviderPrompt(data)) return { dictionary: null, payload: alone };
  const latest = latestDictionary();
  if (latest !== null) {
    const payload = zstdCompressSync(raw, {
      dictionary: zstdDecompressSync(latest.content),
    });
    if (payload.length < alone.length / 2)
      return { dictionary: latest, payload };
  }
  return {
    dictionary: { content: alone, id: null },
    payload: zstdCompressSync(raw, { dictionary: raw }),
  };
}

export function packEventData(
  data: string,
  latestDictionary: () => { content: Buffer; id: number } | null,
): PackedEventData | null {
  if (data.includes('"imageGeneration"')) return null;
  const value: unknown = JSON.parse(data);
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  const skeleton = JSON.stringify({
    $packed: 1,
    ...Object.fromEntries(Object.entries(shortenStrings(value) ?? {})),
  });
  const raw = Buffer.from(data, "utf8");
  const { dictionary, payload } = compress(raw, data, latestDictionary);
  if (
    skeleton.length + payload.length > raw.length * (1 - MIN_SAVED_FRACTION) ||
    unpack(payload, dictionary?.content ?? null) !== data
  )
    return null;
  return { dictionary, payload, skeleton };
}
