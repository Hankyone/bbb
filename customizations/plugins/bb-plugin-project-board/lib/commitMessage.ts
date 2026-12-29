const MAX_SUBJECT_LENGTH = 72;

export function subjectFromStat(stat: string | null): string {
  const files = (stat ?? "")
    .split("\n")
    .filter((line) => line.includes(" | "))
    .map((line) => line.slice(0, line.lastIndexOf(" | ")).trim())
    .map((path) => path.replace(/[{}]/gu, "").split("/").at(-1) ?? path)
    .filter((name) => name.length > 0);
  if (files.length === 0) return "Update project files";
  for (let shown = Math.min(3, files.length); shown > 0; shown -= 1) {
    const rest = files.length - shown;
    const named = files.slice(0, shown).join(", ");
    const subject = `Update ${named}${rest > 0 ? ` and ${rest} more` : ""}`;
    if (subject.length <= MAX_SUBJECT_LENGTH) return subject;
  }
  return `Update ${files.length} file${files.length === 1 ? "" : "s"}`;
}
