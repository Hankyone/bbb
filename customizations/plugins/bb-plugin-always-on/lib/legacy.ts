import type { ItemSection } from "./contract.ts";
import type { NewItem } from "./store.ts";

const MAX_TITLE = 120;
const MAX_KEY = 48;

export function keyFor(title: string, taken: ReadonlySet<string>): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = (slug.length <= MAX_KEY ? slug : slug.slice(0, MAX_KEY + 1).replace(/-[^-]*$/, "").slice(0, MAX_KEY)) || "item";
  let key = base;
  for (let suffix = 2; taken.has(key); suffix += 1) key = `${base}-${suffix}`;
  return key;
}

function splitTitle(text: string): { title: string; body: string } {
  const bold = /^\*\*(.+?)\*\*[\s.:,;—-]*/.exec(text);
  if (bold) return { title: bold[1].replace(/[.:]+$/, "").trim(), body: text.slice(bold[0].length).trim() };
  const sentence = /^(.+?[.!?])(\s+|$)/.exec(text);
  const first = sentence && sentence[1].length <= MAX_TITLE ? sentence[1] : null;
  if (first) return { title: first.replace(/\.$/, ""), body: text.slice(first.length).trim() };
  if (text.length <= MAX_TITLE) return { title: text, body: "" };
  const cut = text.slice(0, MAX_TITLE).replace(/\s+\S*$/, "");
  return { title: `${cut}…`, body: text };
}

export function splitBrief(markdown: string): NewItem[] {
  const drafts: Array<{ section: ItemSection; lines: string[] }> = [];
  let section: ItemSection = "worth-knowing";
  let current: { section: ItemSection; lines: string[] } | null = null;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      section = /needs\s+you/i.test(heading[1]) ? "needs-you" : "worth-knowing";
      current = null;
      continue;
    }
    if (line.trim() === "") continue;
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet || current === null) {
      current = { section, lines: [bullet ? bullet[1] : line.trim()] };
      drafts.push(current);
      continue;
    }
    current.lines.push(line.replace(/^ {2}/, ""));
  }
  const taken = new Set<string>();
  return drafts.map((draft) => {
    const { title, body } = splitTitle(draft.lines[0]);
    const rest = draft.lines.slice(1).join("\n");
    const key = keyFor(title, taken);
    taken.add(key);
    return { key, section: draft.section, title, body: [body, rest].filter(Boolean).join("\n") };
  });
}
