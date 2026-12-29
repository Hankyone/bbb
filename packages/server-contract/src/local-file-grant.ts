import { z } from "zod";

export const LOCAL_FILE_READER_HEADER = "x-bb-local-file-reader";
export const LOCAL_FILE_GRANT_CONTENT_TYPE =
  "application/vnd.bb.local-file-grant+json";

const LOCAL_FILE_READER_PATTERN = /^([\w-]{1,128}) ([a-f0-9]{64})$/u;

export interface LocalFileReader {
  hostId: string;
  keyHash: string;
}

export function formatLocalFileReader(reader: LocalFileReader): string {
  return `${reader.hostId} ${reader.keyHash}`;
}

export function parseLocalFileReader(
  value: string | null,
): LocalFileReader | null {
  const match = LOCAL_FILE_READER_PATTERN.exec(value ?? "");
  const [, hostId, keyHash] = match ?? [];
  return hostId === undefined || keyHash === undefined
    ? null
    : { hostId, keyHash };
}

export const localFileGrantSchema = z
  .object({
    ticket: z.string().regex(/^[a-f0-9]{64}$/u),
    status: z.union([z.literal(200), z.literal(206)]),
    headers: z.array(z.tuple([z.string(), z.string()])).max(32),
    offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    length: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  })
  .strict();
export type LocalFileGrant = z.infer<typeof localFileGrantSchema>;
