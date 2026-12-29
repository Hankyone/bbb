// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin/testing/app";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { automationQueryClient } from "../automation-route.js";
import type {
  AutomationDetailResponse,
  AutomationRunResponse,
  FailingAutomationsResponse,
} from "./schemas.js";

const calls: { method: string; input: unknown }[] = [];
const app = await loadPluginApp(() => import("../app"), {
  pluginId: "automations",
  remote: {
    signal: new AbortController().signal,
    async call(_owner, method, input) {
      calls.push({ method, input });
      return answer(method);
    },
  },
});
const panel = app.navPanels[0]!;
const useBadge = panel.experimental_useBadge!;

function Badge() {
  const badge = useBadge();
  return badge === null ? (
    <span>no badge</span>
  ) : (
    <span>{`${badge.label} -> ${badge.subPath ?? "list"}`}</span>
  );
}

function automation(
  id: string,
  name: string,
  overrides: Partial<AutomationDetailResponse> = {},
): AutomationDetailResponse {
  return {
    id,
    projectId: "proj_1",
    name,
    enabled: true,
    trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
    execution: {
      mode: "script",
      script: "exit 1",
      scriptFile: "script.sh",
      timeoutMs: 120_000,
      workingDirectory: { type: "automation-storage" },
      resolvedWorkingDirectory: "/tmp",
    },
    origin: "human",
    createdByThreadId: null,
    nextRunAt: 1_800_000_000_000,
    lastRunAt: 1_700_000_000_000,
    runCount: 2,
    lastRunStatus: "succeeded",
    lastRunThreadId: null,
    lastError: null,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

function listed({ execution, ...rest }: AutomationDetailResponse) {
  const { resolvedWorkingDirectory: _, ...shown } = {
    resolvedWorkingDirectory: null,
    ...execution,
  };
  return { ...rest, execution: shown };
}

function failedRun(id: string): AutomationRunResponse {
  return {
    id,
    automationId: "auto_z",
    runMode: "script",
    threadId: null,
    status: "failed",
    trigger: "schedule",
    skipReason: null,
    error: `error of ${id}`,
    output: null,
    exitCode: 1,
    scheduledFor: 1_700_000_000_000,
    startedAt: 1_700_000_000_000,
    finishedAt: 1_700_000_001_000,
  };
}

const FAILED = automation("auto_z", "Zulu check", {
  lastRunStatus: "failed",
  lastError: "error of run_new",
});

let failing: FailingAutomationsResponse["automations"];
const scrollIntoView = vi.fn();

function answer(method: string): unknown {
  switch (method) {
    case "svc.automations.failing":
      return { automations: failing };
    case "svc.automations.overview":
      return {
        automations: [automation("auto_a", "Alpha check"), FAILED].map(
          (entry) => ({
            automation: listed(entry),
            project: { id: "proj_1", name: "bb" },
          }),
        ),
      };
    case "svc.automations.get":
      return failing.length > 0 ? FAILED : { ...FAILED, lastError: null };
    case "svc.automations.runs":
      return {
        runs: [failedRun("run_new"), failedRun("run_old")],
        nextCursor: null,
      };
    case "svc.automations.dismiss":
      failing = [];
      return { dismissed: true };
    default:
      throw new Error(`unexpected call ${method}`);
  }
}

beforeEach(() => {
  automationQueryClient.clear();
  calls.length = 0;
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
  failing = [
    {
      id: "auto_z",
      projectId: "proj_1",
      name: "Zulu check",
      runId: "run_new",
    },
  ];
});
afterEach(cleanup);

describe("failed automations", () => {
  it("points the badge at the one that failed, or at the list for several", async () => {
    const { component } = panel;
    onTestFinished(() => void Object.assign(panel, { component }));
    const slot = renderSlot(Object.assign(panel, { component: Badge }), {
      subPath: "",
    });
    expect(
      await screen.findByText("Zulu check failed -> proj_1/auto_z"),
    ).toBeTruthy();

    failing = [
      ...failing,
      {
        id: "auto_a",
        projectId: "proj_1",
        name: "Alpha check",
        runId: "run_a",
      },
    ];
    await slot.behavior.emitRealtime("svc.automations.changed", {
      projectId: "proj_1",
      kind: "automations-changed",
    });
    expect(
      await screen.findByText("2 automations failed -> list"),
    ).toBeTruthy();
  });

  it("brings the failed run into view and dismisses exactly that run", async () => {
    const slot = renderSlot(panel, { subPath: "proj_1/auto_z" });

    const dismiss = await screen.findByRole("button", { name: "Dismiss" });
    expect(scrollIntoView).toHaveBeenCalledOnce();
    expect(scrollIntoView.mock.contexts[0]).toHaveProperty(
      "textContent",
      expect.stringContaining("error of run_new"),
    );

    fireEvent.click(dismiss);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "svc.automations.dismiss",
        input: {
          projectId: "proj_1",
          automationId: "auto_z",
          runId: "run_new",
        },
      }),
    );
    await slot.behavior.emitRealtime("svc.automations.changed", {
      projectId: "proj_1",
      kind: "automations-changed",
    });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull(),
    );
    expect(screen.getByText("error of run_new")).toBeTruthy();
  });

  it("lists the failed automation first and marks it", async () => {
    renderSlot(panel, { subPath: "" });

    await screen.findByText("Failed");
    const rows = [
      ...document.querySelectorAll<HTMLElement>("[data-resource-row]"),
    ].map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Zulu check");
    expect(rows[0]).toContain("Failed");
    expect(rows[1]).not.toContain("Failed");
  });
});
