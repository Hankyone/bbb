import type { ThreadEventRow } from "@bb/domain";
import type { TimelineRow } from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import {
  buildThreadTimelineFromEvents,
  buildTimelineRowTitle,
  buildTimelineViewRows,
  formatThreadTimelineText,
  type ThreadTimelineViewRow,
  type TimelineBackgroundTurnsRow,
} from "../src/index.js";
import { EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT } from "../src/accepted-client-request-context.js";
import {
  createTimelineEventFactory,
  fromRows,
} from "./timeline-test-harness.js";

type TurnSpec =
  | { kind: "user"; turnId: string; reply: string }
  | {
      kind: "background";
      turnId: string;
      reply: string;
      status?: "completed" | "failed";
    }
  | { kind: "background-steered-by-user"; turnId: string; reply: string }
  | { kind: "plugin"; turnId: string; reply: string };

function buildTimelineRows(
  specs: readonly TurnSpec[],
  completedTurnDisplay: "collapse" | "flat" = "collapse",
): TimelineRow[] {
  const event = createTimelineEventFactory({ threadId: "thread-1" });
  const rows: ThreadEventRow[] = [];
  for (const spec of specs) {
    const { turnId } = spec;
    const requested =
      spec.kind === "user"
        ? event.clientTurnRequested({ text: `Question for ${turnId}` })
        : event.clientTurnRequested({
            text: "wake",
            ...(spec.kind === "plugin"
              ? { originPluginId: "always-on" }
              : { background: true }),
            input: [
              {
                type: "text",
                text: "wake",
                mentions: [],
                visibility: "agent-only",
              },
            ],
          });
    rows.push(requested);
    rows.push(event.turnStarted({ turnId }));
    rows.push(
      event.inputAccepted({
        clientRequestId: requested.data.requestId,
        turnId,
      }),
    );
    if (spec.kind === "background-steered-by-user") {
      const steer = event.clientTurnRequested({
        text: "Also check the logs",
        target: { kind: "steer", expectedTurnId: turnId },
      });
      rows.push(steer);
      rows.push(
        event.inputAccepted({ clientRequestId: steer.data.requestId, turnId }),
      );
    }
    const commandId = `command-${turnId}`;
    rows.push(
      event.commandStarted({ turnId, itemId: commandId, command: "ls" }),
    );
    rows.push(
      event.commandCompleted({ turnId, itemId: commandId, command: "ls" }),
    );
    rows.push(event.assistantCompleted({ turnId, text: spec.reply }));
    rows.push(
      event.turnCompleted({
        turnId,
        status: spec.kind === "background" ? spec.status : "completed",
      }),
    );
  }
  return buildThreadTimelineFromEvents({
    acceptedClientRequestContext: EMPTY_ACCEPTED_CLIENT_REQUEST_CONTEXT,
    contextWindowEvents: [],
    events: fromRows(rows),
    options: {
      completedTurnDisplay,
      includeNestedRows: false,
      omitSettledDelegationChildRows: false,
      includeDiagnosticOperations: false,
      isLatestPage: true,
      threadStatus: "idle",
      threadName: "",
      summarizeShellCommands: true,
      workspaceRoot: null,
    },
  }).rows;
}

function backgroundGroups(
  rows: readonly ThreadTimelineViewRow[],
): TimelineBackgroundTurnsRow[] {
  return rows.filter(
    (row): row is TimelineBackgroundTurnsRow => row.kind === "background-turns",
  );
}

function turnIdsOf(rows: readonly ThreadTimelineViewRow[]): string[] {
  return [
    ...new Set(
      rows.flatMap((row) => (row.turnId === null ? [] : [row.turnId])),
    ),
  ];
}

function titleOf(row: ThreadTimelineViewRow): string {
  return buildTimelineRowTitle(row, {
    summaryStyle: "bundle",
    workStyle: "default",
  }).plain;
}

function outline(rows: readonly ThreadTimelineViewRow[]): string[] {
  return rows.map((row) =>
    row.kind === "background-turns"
      ? `group:${turnIdsOf(row.children).join(",")}`
      : `${row.kind}:${row.turnId}`,
  );
}

describe("background turn folding", () => {
  it("folds consecutive background turns into one row and splits runs at a user turn", () => {
    const rows = buildTimelineRows([
      { kind: "user", turnId: "turn-u1", reply: "On it" },
      { kind: "background", turnId: "turn-b1", reply: "Nothing new" },
      { kind: "background", turnId: "turn-b2", reply: "Still nothing" },
      { kind: "background", turnId: "turn-b3", reply: "One new email" },
      { kind: "user", turnId: "turn-u2", reply: "Anytime" },
      { kind: "background", turnId: "turn-b4", reply: "Quiet" },
    ]);
    const viewRows = buildTimelineViewRows(rows);
    const groups = backgroundGroups(viewRows);

    expect(outline(viewRows)).toEqual([
      "conversation:turn-u1",
      "turn:turn-u1",
      "conversation:turn-u1",
      "group:turn-b1,turn-b2,turn-b3",
      "conversation:turn-u2",
      "turn:turn-u2",
      "conversation:turn-u2",
      "group:turn-b4",
    ]);
    expect(groups.map((group) => group.turnCount)).toEqual([3, 1]);
    expect(groups.map(titleOf)).toEqual([
      "3 background updates",
      "1 background update",
    ]);
  });

  it("leaves a timeline without background turns exactly as it was", () => {
    const rows = buildTimelineRows([
      { kind: "user", turnId: "turn-u1", reply: "One" },
      { kind: "user", turnId: "turn-u2", reply: "Two" },
    ]);

    expect(rows.some((row) => row.backgroundTurn === true)).toBe(false);
    expect(outline(buildTimelineViewRows(rows))).toEqual([
      "conversation:turn-u1",
      "turn:turn-u1",
      "conversation:turn-u1",
      "conversation:turn-u2",
      "turn:turn-u2",
      "conversation:turn-u2",
    ]);
  });

  it("shows the folded turns' own rows when expanded", () => {
    const rows = buildTimelineRows([
      { kind: "background", turnId: "turn-b1", reply: "Nothing new" },
      { kind: "background", turnId: "turn-b2", reply: "One new email" },
    ]);
    const unfolded = buildTimelineViewRows(
      rows.map(({ backgroundTurn: _backgroundTurn, ...row }) => row),
    );
    const [group] = backgroundGroups(buildTimelineViewRows(rows));

    expect(outline(group?.children ?? [])).toEqual(outline(unfolded));
    expect(
      group?.children.flatMap((row) =>
        row.kind === "conversation" ? [row.text] : [],
      ),
    ).toEqual(["Nothing new", "One new email"]);
  });

  it("does not fold a background turn that a user message steered into", () => {
    const rows = buildTimelineRows([
      { kind: "background", turnId: "turn-b1", reply: "Nothing new" },
      {
        kind: "background-steered-by-user",
        turnId: "turn-b2",
        reply: "Logs look fine",
      },
      { kind: "background", turnId: "turn-b3", reply: "Quiet" },
    ]);
    const groups = backgroundGroups(buildTimelineViewRows(rows));

    expect(groups.map((group) => turnIdsOf(group.children))).toEqual([
      ["turn-b1"],
      ["turn-b3"],
    ]);
  });

  it("folds background turns in the flat completed-turn display too", () => {
    const rows = buildTimelineRows(
      [
        { kind: "background", turnId: "turn-b1", reply: "Nothing new" },
        { kind: "background", turnId: "turn-b2", reply: "Quiet" },
      ],
      "flat",
    );
    const viewRows = buildTimelineViewRows(rows);

    expect(outline(viewRows)).toEqual(["group:turn-b1,turn-b2"]);
  });

  it("folds a plugin's turn only when its reply is ::silent, and hides that reply", () => {
    const rows = buildTimelineRows([
      { kind: "plugin", turnId: "turn-news", reply: "One new email" },
      { kind: "plugin", turnId: "turn-quiet", reply: "::silent" },
    ]);
    const viewRows = buildTimelineViewRows(rows);

    expect(turnIdsOf(backgroundGroups(viewRows))).toEqual([]);
    expect(
      backgroundGroups(viewRows).map((group) => turnIdsOf(group.children)),
    ).toEqual([["turn-quiet"]]);
    expect(formatThreadTimelineText(rows)).toContain("One new email");
    expect(JSON.stringify(rows)).not.toContain("::silent");
  });

  it("folds a plugin's turn that ends with ::silent, and never shows the marker", () => {
    const rows = buildTimelineRows([
      {
        kind: "plugin",
        turnId: "turn-note",
        reply: "Sent already.\n\n::silent",
      },
    ]);
    const viewRows = buildTimelineViewRows(rows);

    expect(
      backgroundGroups(viewRows).map((group) => turnIdsOf(group.children)),
    ).toEqual([["turn-note"]]);
    expect(JSON.stringify(rows)).toContain("Sent already.");
    expect(JSON.stringify(rows)).not.toContain("::silent");
  });

  it("flags failed background turns on the folded row", () => {
    const rows = buildTimelineRows([
      { kind: "background", turnId: "turn-b1", reply: "Nothing new" },
      {
        kind: "background",
        turnId: "turn-b2",
        reply: "Partial",
        status: "failed",
      },
    ]);
    const [group] = backgroundGroups(buildTimelineViewRows(rows));

    expect(group?.errorCount).toBe(1);
    expect(titleOf(group!)).toBe("2 background updates (1 error)");
    expect(formatThreadTimelineText(rows)).toContain(
      "2 background updates (1 error)",
    );
  });
});
