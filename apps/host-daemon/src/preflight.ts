import { readFile } from "node:fs/promises";

export const HOST_DAEMON_PREFLIGHT_FLAG = "--preflight";

export async function readHostDependencyNames(
  packageJsonPath: string,
): Promise<string[]> {
  let raw: string;
  try {
    raw = await readFile(packageJsonPath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(raw);
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    !("name" in parsed) ||
    parsed.name !== "bb-app"
  ) {
    return [];
  }
  if (
    !("bbHostDependencies" in parsed) ||
    !Array.isArray(parsed.bbHostDependencies) ||
    !parsed.bbHostDependencies.every((name) => typeof name === "string")
  ) {
    throw new Error(`${packageJsonPath} does not list bbHostDependencies`);
  }
  return parsed.bbHostDependencies;
}
