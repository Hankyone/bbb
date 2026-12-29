import { z } from "zod";

export const BUILTIN_SIDEBAR = "__builtin__";
export const T3_SIDEBAR = "t3sidebar/inbox";
const KEY = "sidebar.threadListProvider";
const preferenceSchema = z.object({
  revision: z.number().int().nonnegative(),
  value: z.string(),
});
const responseSchema = z.object({
  preferences: z.object({ [KEY]: preferenceSchema }),
});

export async function toggleSidebarProvider(
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const response = await fetchImpl("/api/v1/preferences/ui");
  if (!response.ok) throw new Error("Couldn't read the sidebar preference.");
  const entry = responseSchema.parse(await response.json()).preferences[KEY];
  const next =
    entry.value === T3_SIDEBAR || entry.value === "__automatic__"
      ? BUILTIN_SIDEBAR
      : T3_SIDEBAR;
  const result = await fetchImpl(`/api/v1/preferences/ui/${KEY}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedRevision: entry.revision, value: next }),
  });
  if (!result.ok) throw new Error("Couldn't switch sidebars. Try again.");
  return next;
}
