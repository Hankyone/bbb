import path from "node:path";

export const WORKSPACES_DIR_NAME = "workspaces";

export const CORE_WORKSPACES_DIR_NAME = "personal-workspaces";

export const ARCHIVE_DIR_NAME = "archived-workspaces";

const ARCHIVE_SEPARATOR = "@";

export class PersonalWorkspacePathError extends Error {}

function isSinglePathSegment(value: string): boolean {
  return (
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    path.basename(value) === value
  );
}

export function resolveWorkspacePath(args: {
  dataDir: string;
  pathKey: string;
}): string {
  if (!isSinglePathSegment(args.pathKey)) {
    throw new PersonalWorkspacePathError(
      `Personal folder key must be a single path segment: ${args.pathKey}`,
    );
  }
  return path.join(args.dataDir, WORKSPACES_DIR_NAME, args.pathKey);
}

export function resolveArchiveRoot(dataDir: string): string {
  return path.join(dataDir, ARCHIVE_DIR_NAME);
}

export function archivedWorkspaceName(key: string, archivedAt: number): string {
  return `${key}${ARCHIVE_SEPARATOR}${archivedAt}`;
}

export function parseArchivedWorkspaceName(
  name: string,
): { key: string; archivedAt: number } | null {
  const separator = name.lastIndexOf(ARCHIVE_SEPARATOR);
  if (separator <= 0) return null;
  const archivedAt = Number(name.slice(separator + 1));
  if (!Number.isSafeInteger(archivedAt)) return null;
  return { key: name.slice(0, separator), archivedAt };
}

export function assertPersonalWorkspacePath(args: {
  dataDir: string;
  path: string;
}): string {
  const target = path.resolve(args.path);
  const parent = path.dirname(target);
  const ownRoot = path.resolve(args.dataDir, WORKSPACES_DIR_NAME);
  const removable =
    parent !== target &&
    isSinglePathSegment(path.basename(target)) &&
    (parent === ownRoot || path.basename(parent) === CORE_WORKSPACES_DIR_NAME);
  if (!removable) {
    throw new PersonalWorkspacePathError(
      `Refusing to use a path outside the personal folder roots: ${args.path}`,
    );
  }
  return target;
}
