import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

const LEGACY_HIDDEN_PREFIX = "hidden-project:";

export async function migrateHiddenProjects(bb: BbPluginApi): Promise<void> {
  for (const key of await bb.storage.kv.list(LEGACY_HIDDEN_PREFIX)) {
    const projectId = key.slice(LEGACY_HIDDEN_PREFIX.length);
    try {
      await bb.sdk.projects.update({ projectId, hidden: true });
    } catch (error) {
      if (!z.object({ status: z.literal(404) }).safeParse(error).success)
        throw error;
    }
    await bb.storage.kv.delete(key);
  }
}
