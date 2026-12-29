import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { outboxItemSchema, type Ack, type OutboxItem } from "./contract.ts";

export const OUTBOX_LIMIT = 1000;
export const EVENT_TEXT_LIMIT = 16_000;

const stateSchema = z.object({
  epoch: z.string(),
  nextSeq: z.number().int().positive(),
  items: z.array(outboxItemSchema),
});
type OutboxState = z.infer<typeof stateSchema>;

export interface Outbox {
  push(text: string, id: string | null, at: number): void;
  ack(ack: Ack): void;
  snapshot(): { epoch: string; items: OutboxItem[] };
}

export interface ParsedLine {
  text: string;
  id: string | null;
}

export function parseEventLine(line: string): ParsedLine | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        if (typeof record.text === "string" && record.text.trim()) {
          const id = typeof record.id === "string" || typeof record.id === "number" ? String(record.id) : null;
          return { text: record.text.trim().slice(0, EVENT_TEXT_LIMIT), id };
        }
      }
    } catch {
      return { text: trimmed.slice(0, EVENT_TEXT_LIMIT), id: null };
    }
  }
  return { text: trimmed.slice(0, EVENT_TEXT_LIMIT), id: null };
}

function load(file: string): OutboxState {
  try {
    return stateSchema.parse(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return { epoch: randomUUID(), nextSeq: 1, items: [] };
  }
}

export function openOutbox(file: string): Outbox {
  const state = load(file);
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(state));
    fs.renameSync(temp, file);
  };
  return {
    push(text, id, at) {
      state.items.push({ seq: state.nextSeq++, at, id, text });
      if (state.items.length > OUTBOX_LIMIT) {
        const removed = state.items.splice(0, state.items.length - OUTBOX_LIMIT + 1);
        const last = removed[removed.length - 1];
        state.items.unshift({
          seq: last.seq,
          at: last.at,
          id: null,
          text: `${removed.length} earlier events were dropped because they were not delivered in time.`,
        });
      }
      save();
    },
    ack({ epoch, seq }) {
      if (epoch !== state.epoch) return;
      const before = state.items.length;
      state.items = state.items.filter((item) => item.seq > seq);
      if (state.items.length !== before) save();
    },
    snapshot() {
      return { epoch: state.epoch, items: [...state.items] };
    },
  };
}
