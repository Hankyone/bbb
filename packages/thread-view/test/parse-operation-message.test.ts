import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "@bb/domain";
import { parseOperationMessage } from "../src/parse-operation-message.js";
import {
  createTimelineEventFactory,
  decodeThreadEventRow,
} from "./timeline-test-harness.js";

const THREAD_ID = "thr_fixauth";
const THREAD_NAME = "Fix auth bug";

function factory() {
  return createTimelineEventFactory({ threadId: THREAD_ID });
}

describe("parseOperationMessage operation titles", () => {
  it("renders provider environment provenance and only opted-in values", () => {
    const event: ThreadEvent = {
      type: "provider.env-resolved",
      threadId: THREAD_ID,
      providerThreadId: "provider-thread-1",
      scope: { kind: "thread" },
      entries: [
        {
          name: "PLUGIN_TOKEN",
          source: { plugin: "auth-proxy" },
          reason: "Authenticate provider traffic",
        },
        {
          name: "PROXY_URL",
          source: { plugin: "auth-proxy" },
          value: "http://127.0.0.1:3334/proxy",
          reason: "Route provider traffic",
        },
      ],
    };
    const message = parseOperationMessage(
      event,
      {
        id: "event-provider-env",
        seq: 1,
        createdAt: 1,
      },
      { includeDiagnosticOperations: true, threadName: "" },
    );

    expect(
      parseOperationMessage(event, { id: "hidden", seq: 1, createdAt: 1 }),
    ).toBeNull();
    expect(message).toMatchObject({
      kind: "operation",
      title: "Provider environment resolved",
      detail: [
        "PLUGIN_TOKEN (auth-proxy) — Authenticate provider traffic",
        "PROXY_URL=http://127.0.0.1:3334/proxy (auth-proxy) — Route provider traffic",
      ].join("\n"),
    });
  });

  describe("provider-unhandled", () => {
    it("hides known provider noise persisted by older versions", () => {
      const rows = [
        {
          ...factory().providerUnhandled(),
          type: "provider/warning" as const,
          data: {
            providerThreadId: "provider-thread-1",
            category: "general" as const,
            summary:
              "Heads up: Long threads and multiple compactions can cause the model to be less accurate. Start a new thread when possible to keep threads small and targeted.",
          },
        },
        factory().providerUnhandled({
          rawType: "warning",
          rawEvent: {
            jsonrpc: "2.0",
            method: "warning",
            params: {
              message:
                "Heads up: Long threads and multiple compactions can cause the model to be less accurate. Start a new thread when possible to keep threads small and targeted.",
            },
          },
        }),
        factory().providerUnhandled({
          rawType: "warning",
          rawEvent: {
            jsonrpc: "2.0",
            method: "warning",
            params: {
              message:
                "Skill descriptions were shortened to fit the skills context budget. Codex can still see every skill.",
            },
          },
        }),
        factory().providerUnhandled({
          rawType: "guardianWarning",
          rawEvent: {
            jsonrpc: "2.0",
            method: "guardianWarning",
            params: {
              message:
                "Automatic approval review approved (risk: low): safe action.",
            },
          },
        }),
        factory().providerUnhandled({
          rawType: "item/commandExecution/terminalInteraction",
          rawEvent: {
            jsonrpc: "2.0",
            method: "item/commandExecution/terminalInteraction",
          },
        }),
        factory().providerUnhandled({
          providerId: "pi",
          rawType: "sdk/unknown",
          rawEvent: {
            jsonrpc: "2.0",
            method: "sdk/message",
            params: { message: { type: "queue_update" } },
          },
        }),
      ];

      for (const row of rows) {
        const { event, meta } = decodeThreadEventRow(row);
        expect(
          parseOperationMessage(event, meta, {
            includeDiagnosticOperations: true,
            threadName: THREAD_NAME,
          }),
        ).toBeNull();
      }
    });

    it("keeps actionable warnings visible", () => {
      const row = factory().providerUnhandled({
        rawType: "warning",
        rawEvent: {
          jsonrpc: "2.0",
          method: "warning",
          params: { message: "The selected model is unavailable." },
        },
      });
      const { event, meta } = decodeThreadEventRow(row);
      expect(
        parseOperationMessage(event, meta, {
          includeDiagnosticOperations: true,
          threadName: THREAD_NAME,
        }),
      ).toMatchObject({ title: "Unhandled codex event" });
    });
  });
});
