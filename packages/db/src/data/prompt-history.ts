import { sql } from "drizzle-orm";
import { unpackedEventDataSql } from "./event-data.js";

export const promptHistoryInputInEvent = sql<string>`(
  SELECT json_group_array(json(part.value) ORDER BY part.key)
  FROM events AS request, json_each(${unpackedEventDataSql({ data: sql`request.data`, id: sql`request.id` })}, '$.input') AS part
  WHERE request.thread_id = prompt_history_entries.thread_id
    AND request.sequence = prompt_history_entries.request_sequence
    AND request.type = 'client/turn/requested'
    AND part.value ->> '$.visibility' IS NOT 'agent-only'
)`;
