import type { PromptInput, ThreadEventType } from "@bb/domain";

export const TEXT_IN_EVENT = "";

export function visiblePromptText(input: readonly PromptInput[]): string {
  return input
    .filter((part) => part.visibility !== "agent-only")
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

function visibleStoredPromptText(input: unknown): string {
  if (!Array.isArray(input)) return "";
  return input
    .flatMap((part: unknown) => {
      const text = field(part, "text");
      return field(part, "type") === "text" &&
        field(part, "visibility") !== "agent-only" &&
        typeof text === "string"
        ? [text]
        : [];
    })
    .join("\n")
    .trim();
}

export function storedEventSearchText(event: {
  data: string;
  type: ThreadEventType;
}): string {
  const data: unknown = JSON.parse(event.data);
  if (event.type === "client/turn/requested")
    return visibleStoredPromptText(field(data, "input"));
  const text =
    event.type === "item/completed"
      ? field(field(data, "item"), "text")
      : field(data, "text");
  return typeof text === "string" ? text.trim() : "";
}
