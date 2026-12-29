import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const LEGACY_STARS_KEY = "starred-project-ids";

export async function migrateFavorites(bb: BbPluginApi): Promise<void> {
  const stored = await bb.storage.kv.get(LEGACY_STARS_KEY);
  if (stored === undefined) return;
  const ids = z.array(z.string()).parse(stored);
  for (const projectId of new Set(ids)) {
    try {
      const project = await bb.sdk.projects.get({ projectId });
      if (project.priority === 0) {
        await bb.sdk.projects.update({ projectId, priority: 1 });
      }
    } catch (error) {
      if (!z.object({ status: z.literal(404) }).safeParse(error).success)
        throw error;
    }
  }
  await bb.storage.kv.delete(LEGACY_STARS_KEY);
}
