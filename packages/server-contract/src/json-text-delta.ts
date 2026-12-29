import { z } from "zod";

export const JSON_TEXT_DELTA_CONTENT_TYPE = "application/vnd.bb.json-delta";

const jsonTextDeltaSchema = z.object({
  length: z.number().int().nonnegative(),
  parts: z.array(
    z.union([
      z.string(),
      z.tuple([z.number().int().nonnegative(), z.number().int().positive()]),
    ]),
  ),
});
export type JsonTextDelta = z.infer<typeof jsonTextDeltaSchema>;

function splitSegments(text: string): string[] {
  const segments: string[] = [];
  let start = 0;
  for (;;) {
    const end = text.indexOf("},", start);
    if (end === -1) break;
    segments.push(text.slice(start, end + 2));
    start = end + 2;
  }
  segments.push(text.slice(start));
  return segments;
}

export function encodeJsonTextDelta(base: string, next: string): JsonTextDelta {
  const baseSegments = splitSegments(base);
  const positions = new Map<string, number>();
  baseSegments.forEach((segment, index) => {
    if (!positions.has(segment)) positions.set(segment, index);
  });
  const parts: JsonTextDelta["parts"] = [];
  let copy: [number, number] | null = null;
  for (const segment of splitSegments(next)) {
    const following = copy === null ? 0 : copy[0] + copy[1];
    if (copy !== null && baseSegments[following] === segment) {
      copy[1] += 1;
      continue;
    }
    const index = positions.get(segment);
    if (index !== undefined) {
      copy = [index, 1];
      parts.push(copy);
      continue;
    }
    copy = null;
    const last = parts.at(-1);
    if (typeof last === "string") parts[parts.length - 1] = last + segment;
    else parts.push(segment);
  }
  return { length: next.length, parts };
}

export function applyJsonTextDelta(base: string, delta: unknown): string {
  const { length, parts } = jsonTextDeltaSchema.parse(delta);
  const segments = splitSegments(base);
  const text = parts
    .map((part) =>
      typeof part === "string"
        ? part
        : segments.slice(part[0], part[0] + part[1]).join(""),
    )
    .join("");
  if (text.length !== length) {
    throw new Error("The JSON delta does not match its base");
  }
  return text;
}
