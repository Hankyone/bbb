export function windowFamily(label: string): string | null {
  const value = label.toLowerCase();
  if (value.includes("on-demand") || value.includes("ondemand")) return "On-demand";
  if (value.includes("plan")) return "Plan";
  if (value.includes("gemini")) return "Gemini";
  if (value.includes("claude")) return "Claude";
  if (value.includes("gpt")) return "GPT";
  return null;
}

export function windowPeriod(label: string): string | null {
  const value = label.toLowerCase();
  if (value.includes("5h") || value.includes("5-hour") || value.includes("five-hour") || value.includes("session")) return "5h";
  if (value.includes("daily") || /\bday\b/.test(value)) return "day";
  if (value.includes("weekly") || value.includes("week") || value.includes("7d")) return "wk";
  if (value.includes("month")) return "mo";
  return null;
}

export function shortWindowLabel(label: string, siblingLabels: readonly string[] = []): string {
  const scopedWeekly = /^weekly · (.+)$/iu.exec(label)?.[1];
  if (scopedWeekly) return `${scopedWeekly.charAt(0).toUpperCase()}${scopedWeekly.slice(1)} wk`;
  if (label.toLowerCase() === "weekly limit" && siblingLabels.some((sibling) => /^weekly · /iu.test(sibling))) return "All wk";
  const family = windowFamily(label);
  const period = windowPeriod(label);
  const periodClash = period !== null
    && siblingLabels.map(windowPeriod).filter((candidate) => candidate === period).length > 1;

  if (family && (periodClash || !period)) return family;
  if (period) return period;
  if (family) return family;
  return label.length > 10 ? label.slice(0, 10) : label;
}
