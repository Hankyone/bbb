import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@get-bb/plugin-sdk/provider-bridge/testing";
import { experimental_killAllChildrenForTests, handleLine } from "./bridge.js";

const options = {
  permissionMode: "full",
  permissionScope: "full",
  approvalReviewer: null,
  permissionEscalation: null,
  reasoningLevel: "medium",
} as const;

const requestSchema = z.object({
  method: z.string(),
  params: z.record(z.string(), z.unknown()),
});

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;
let workspaceDir: string;
let requestLogPath: string;

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "bb-codex-azure-"));
  requestLogPath = join(workspaceDir, "requests.jsonl");
  const scriptPath = join(workspaceDir, "script.json");
  writeFileSync(scriptPath, JSON.stringify({ requestLogPath }));
  vi.stubEnv("AZURE_OPENAI_API_KEY", "test-azure-credential");
  vi.stubEnv("BB_CODEX_BRIDGE_APP_SERVER_COMMAND", process.execPath);
  vi.stubEnv(
    "BB_CODEX_BRIDGE_APP_SERVER_ARGS",
    JSON.stringify([
      fileURLToPath(new URL("./fake-codex-app-server.mjs", import.meta.url)),
      scriptPath,
    ]),
  );
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(() => {
  experimental_killAllChildrenForTests();
  harness.restore();
  vi.unstubAllEnvs();
});

function requests() {
  return readFileSync(requestLogPath, "utf8")
    .trim()
    .split("\n")
    .map((line) => requestSchema.parse(JSON.parse(line)));
}

it.each(["thread/start", "thread/resume", "thread/fork"])(
  "%s maps the Azure picker ID to the deployment and provider",
  async (method) => {
    harness.sendRequest(1, method, {
      threadId: "thr_azure",
      providerThreadId: "source-rollout",
      sourceProviderThreadId: "source-rollout",
      cwd: workspaceDir,
      instructionMode: "append",
      options: { ...options, model: "azure/gpt-6-astra" },
    });
    expect((await harness.waitForResponse(1)).error).toBeUndefined();
    expect(
      requests().find((request) => request.method === method)?.params,
    ).toMatchObject({
      model: "gpt-6-astra",
      modelProvider: "azure",
      config: {
        model_provider: "azure",
      },
    });
    const config = requests().find((request) => request.method === method)
      ?.params.config;
    expect(config).not.toHaveProperty("model_context_window");
    expect(config).not.toHaveProperty("model_auto_compact_token_limit");
    expect(config).not.toHaveProperty("model_max_output_tokens");
  },
);

it("switches providers in both directions while retaining the conversation and native compaction", async () => {
  harness.sendRequest(1, "thread/start", {
    threadId: "thr_azure",
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...options, model: "gpt-6-astra" },
  });
  const started = await harness.waitForResponse(1);
  const { providerThreadId } = z
    .object({ providerThreadId: z.string() })
    .parse(started.result);

  for (const [id, model] of [
    [2, "azure/gpt-6-astra"],
    [3, "gpt-6-astra"],
  ] as const) {
    harness.sendRequest(id, "turn/start", {
      threadId: "thr_azure",
      providerThreadId,
      clientRequestId: `creq_azuretest${id}`,
      input: [{ type: "text", text: "hello", mentions: [] }],
      options: { ...options, model },
    });
    expect((await harness.waitForResponse(id)).error).toBeUndefined();
  }

  const resumes = requests().filter(
    (request) => request.method === "thread/resume",
  );
  expect(resumes.map((request) => request.params.modelProvider)).toEqual([
    "azure",
    "openai",
  ]);
  expect(resumes.map((request) => request.params.threadId)).toEqual([
    providerThreadId,
    providerThreadId,
  ]);
  expect(
    requests()
      .filter((request) => request.method === "turn/start")
      .map((request) => request.params.model),
  ).toEqual(["gpt-6-astra", "gpt-6-astra"]);
  expect(resumes[1]?.params.config).not.toHaveProperty("model_context_window");

  harness.sendRequest(4, "turn/start", {
    threadId: "thr_azure",
    providerThreadId,
    clientRequestId: "creq_azuretest4",
    input: [
      {
        type: "text",
        text: "/compact",
        mentions: [
          {
            start: 0,
            end: 8,
            resource: {
              kind: "command",
              trigger: "/",
              name: "compact",
              source: "command",
              origin: "builtin",
              label: "compact",
              argumentHint: null,
            },
          },
        ],
      },
    ],
    options: { ...options, model: "azure/gpt-6-astra" },
  });
  expect((await harness.waitForResponse(4)).error).toBeUndefined();
  expect(
    requests().filter((request) => request.method === "thread/compact/start"),
  ).toMatchObject([{ params: { threadId: providerThreadId } }]);
});

it.each([
  ["gpt-6-astra", "bb-account-pool"],
  ["azure/gpt-6-astra", "azure"],
])(
  "routes %s correctly when account pooling is configured",
  async (model, provider) => {
    harness.sendRequest(1, "thread/start", {
      threadId: "thr_poolroute",
      cwd: workspaceDir,
      instructionMode: "append",
      options: {
        ...options,
        model,
        envVars: {
          CODEX_OPENAI_BASE_URL: "https://bb.example/pool/v1",
          CODEX_POOL_AUTH_TOKEN: "test-pool-token",
        },
      },
    });
    expect((await harness.waitForResponse(1)).error).toBeUndefined();
    expect(
      requests().find((request) => request.method === "thread/start")?.params,
    ).toMatchObject({
      model: "gpt-6-astra",
      modelProvider: provider,
      config: { model_provider: provider },
    });
  },
);
