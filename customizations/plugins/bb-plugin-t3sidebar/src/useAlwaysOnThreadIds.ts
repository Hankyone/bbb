import { useEffect, useState } from "react";
import { z } from "zod";

const LIST_STATES_URL = "/api/v1/plugins/always-on/rpc/listStates";
const STATUS_CHANGE_EVENT = "always-on-status-changed";
const REFRESH_MS = 15_000;
const NO_THREADS: ReadonlySet<string> = new Set();

const listStatesResponseSchema = z.object({
  ok: z.literal(true),
  result: z.array(z.object({ threadId: z.string() })),
});

async function loadAlwaysOnThreadIds(): Promise<ReadonlySet<string> | null> {
  try {
    const response = await fetch(LIST_STATES_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (!response.ok) return null;
    const parsed = listStatesResponseSchema.safeParse(await response.json());
    if (!parsed.success) return null;
    return new Set(parsed.data.result.map((listener) => listener.threadId));
  } catch {
    return null;
  }
}

function sameIds(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

export function useAlwaysOnThreadIds(): ReadonlySet<string> {
  const [ids, setIds] = useState(NO_THREADS);
  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      const next = await loadAlwaysOnThreadIds();
      if (cancelled || next === null) return;
      setIds((current) => (sameIds(current, next) ? current : next));
    };
    const onChange = () => void refresh();
    onChange();
    const timer = setInterval(onChange, REFRESH_MS);
    window.addEventListener(STATUS_CHANGE_EVENT, onChange);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(STATUS_CHANGE_EVENT, onChange);
    };
  }, []);
  return ids;
}
