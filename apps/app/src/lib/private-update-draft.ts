import { z } from "zod";

const targetSchema = z.object({
  projectId: z.string().regex(/^proj_[a-zA-Z0-9]+$/),
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/),
});

export function readPrivateUpdateDraftTarget(search: string) {
  const params = new URLSearchParams(search);
  const target = targetSchema.safeParse({
    projectId: params.get("updateProject"),
    version: params.get("updateVersion"),
  });
  return target.success ? target.data : null;
}

export function privateUpdateDraftSearch(projectId: string, version: string) {
  return `?${new URLSearchParams({ updateProject: projectId, updateVersion: version })}`;
}
