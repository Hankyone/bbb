import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ProjectIconResult } from "./findProjectIcon";
import { z } from "zod";
import {
  projectIconChoiceSchema,
  type ProjectIconChoice,
} from "./projectIconChoice";

export function createProjectIconOverrides(
  db: ReturnType<BbPluginApi["storage"]["database"]>,
) {
  const read = (projectId: string): ProjectIconChoice | null => {
    const row = db
      .prepare("SELECT value FROM project_icons WHERE project_id = ?")
      .get(projectId);
    if (!row) return null;
    return projectIconChoiceSchema.parse(
      JSON.parse(z.object({ value: z.string() }).parse(row).value),
    );
  };
  const write = (projectId: string, icon: ProjectIconChoice | null) => {
    if (icon === null)
      db.prepare("DELETE FROM project_icons WHERE project_id = ?").run(
        projectId,
      );
    else
      db.prepare(
        "INSERT INTO project_icons (project_id, value) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET value = excluded.value",
      ).run(projectId, JSON.stringify(icon));
    return { icon };
  };
  return { read, write };
}

const foundProjectIconSchema = z.object({
  dataUri: z.string().nullable(),
  svgData: z.string().nullable(),
  kind: z.enum([
    "favicon",
    "appicon",
    "manifest",
    "html",
    "tech-stack",
    "default",
  ]),
});

export function createFoundProjectIcons(
  db: ReturnType<BbPluginApi["storage"]["database"]>,
) {
  const read = (key: string): ProjectIconResult | null => {
    const row = db
      .prepare("SELECT value FROM found_project_icons WHERE source_key = ?")
      .get(key);
    if (!row) return null;
    const parsed = foundProjectIconSchema.safeParse(
      JSON.parse(z.object({ value: z.string() }).parse(row).value),
    );
    return parsed.success ? parsed.data : null;
  };
  const write = (key: string, value: ProjectIconResult) => {
    db.prepare(
      "INSERT INTO found_project_icons (source_key, value) VALUES (?, ?) ON CONFLICT(source_key) DO UPDATE SET value = excluded.value",
    ).run(key, JSON.stringify(value));
  };
  return { read, write };
}
