import assert from "node:assert/strict";
import type { ComposerMention } from "@get-bb/plugin-sdk/app";
import { stripChildMention, stripMentionRanges } from "./mention.ts";

const PLUGIN_ID = "bb-plugin-supersede";

function pluginMention(
  from: number,
  label: string,
  overrides: { pluginId?: string; provider?: string; id?: string } = {},
): ComposerMention {
  return {
    from,
    to: from + label.length,
    label,
    kind: "plugin",
    pluginId: overrides.pluginId ?? PLUGIN_ID,
    provider: overrides.provider ?? "child",
    id: overrides.id ?? "thr_1",
    icon: null,
  };
}

{
  const got = stripMentionRanges(
    { text: "Set up Composio Integration more text", mentions: [] },
    [{ from: 0, to: 27 }],
  );
  assert.equal(got.text, "more text");
}

{
  const got = stripMentionRanges(
    { text: "hello Set up Composio Integration there", mentions: [] },
    [{ from: 6, to: 33 }],
  );
  assert.equal(got.text, "hello there");
}

{
  const child = pluginMention(0, "Set up Composio Integration");
  const got = stripChildMention(
    {
      text: "Set up Composio Integration please continue",
      mentions: [child],
    },
    PLUGIN_ID,
    "thr_1",
  );
  assert.deepEqual(got, { text: "please continue", mentions: [] });
}

{
  const before = pluginMention(0, "Docs", { provider: "note", id: "n1" });
  const child = pluginMention(5, "Old work");
  const after = pluginMention(21, "Spec", { provider: "note", id: "n2" });
  const got = stripChildMention(
    { text: "Docs Old work review Spec now", mentions: [before, child, after] },
    PLUGIN_ID,
    "thr_1",
  );
  assert.equal(got.text, "Docs review Spec now");
  assert.deepEqual(got.mentions, [before, { ...after, from: 12, to: 16 }]);
  assert.equal(got.text.slice(12, 16), "Spec");
}

{
  const child = pluginMention(6, "Old work");
  const trailing = pluginMention(15, "Spec", { provider: "note", id: "n2" });
  const got = stripChildMention(
    { text: "      Old work Spec", mentions: [child, trailing] },
    PLUGIN_ID,
    "thr_1",
  );
  assert.equal(got.text, "Spec");
  assert.deepEqual(got.mentions, [{ ...trailing, from: 0, to: 4 }]);
}

{
  const foreign = pluginMention(0, "Old work", { pluginId: "other-plugin" });
  const draft = { text: "Old work keep", mentions: [foreign] };
  assert.equal(stripChildMention(draft, PLUGIN_ID, "thr_1"), draft);
}

{
  const otherChild = pluginMention(0, "Other", { id: "thr_2" });
  const draft = { text: "Other keep", mentions: [otherChild] };
  assert.equal(stripChildMention(draft, PLUGIN_ID, "thr_1"), draft);
}

{
  const note = pluginMention(34, "Spec", { provider: "note", id: "n2" });
  const got = stripChildMention(
    { text: "Set up Composio Integration  keep Spec", mentions: [note] },
    PLUGIN_ID,
    "thr_1",
    "Set up Composio Integration",
  );
  assert.equal(got.text, "keep Spec");
  assert.deepEqual(got.mentions, [{ ...note, from: 5, to: 9 }]);
}

{
  const draft = { text: "leave me", mentions: [] };
  assert.equal(stripChildMention(draft, PLUGIN_ID, "thr_1", null), draft);
}
