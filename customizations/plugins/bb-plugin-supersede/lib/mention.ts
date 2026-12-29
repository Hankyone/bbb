import type { ComposerDraft, ComposerMention } from "@get-bb/plugin-sdk/app";

export const CHILD_MENTION_PROVIDER = "child";

type TextRange = { from: number; to: number };

function removeRange(draft: ComposerDraft, range: TextRange): ComposerDraft {
  const length = range.to - range.from;
  return {
    text: `${draft.text.slice(0, range.from)}${draft.text.slice(range.to)}`,
    mentions: draft.mentions
      .filter((mention) => mention.to <= range.from || mention.from >= range.to)
      .map((mention) =>
        mention.from >= range.to
          ? { ...mention, from: mention.from - length, to: mention.to - length }
          : mention,
      ),
  };
}

function trimLeadingWhitespace(draft: ComposerDraft): ComposerDraft {
  const length = draft.text.length - draft.text.replace(/^\s+/, "").length;
  return length === 0 ? draft : removeRange(draft, { from: 0, to: length });
}

export function stripMentionRanges(
  draft: ComposerDraft,
  ranges: readonly TextRange[],
): ComposerDraft {
  const ordered = [...ranges].sort((a, b) => b.from - a.from);
  let next = draft;
  for (const range of ordered) {
    let from = Math.max(0, range.from);
    let to = Math.min(next.text.length, range.to);
    if (to <= from) continue;
    if (to < next.text.length && next.text[to] === " ") to += 1;
    else if (from > 0 && next.text[from - 1] === " ") from -= 1;
    next = removeRange(next, { from, to });
  }
  return trimLeadingWhitespace(next);
}

export function childMentionsFor(
  mentions: readonly ComposerMention[],
  pluginId: string,
  threadId?: string | null,
): ComposerMention[] {
  return mentions.filter(
    (mention) =>
      mention.kind === "plugin" &&
      mention.pluginId === pluginId &&
      mention.provider === CHILD_MENTION_PROVIDER &&
      (!threadId || mention.id === threadId),
  );
}

export function stripChildMention<D extends ComposerDraft>(
  draft: D,
  pluginId: string,
  threadId?: string | null,
  label?: string | null,
): D | ComposerDraft {
  const matched = childMentionsFor(draft.mentions, pluginId, threadId);
  if (matched.length > 0) return stripMentionRanges(draft, matched);
  const chip = label?.trim();
  if (!chip || !draft.text.startsWith(chip)) return draft;
  return trimLeadingWhitespace(
    removeRange(draft, { from: 0, to: chip.length }),
  );
}
