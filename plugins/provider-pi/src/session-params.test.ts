import { describe, expect, it } from "vitest";
import { buildPiSessionParams } from "./session-params.js";

describe("buildPiSessionParams", () => {
  it("injects the bb thread id into the shell env and drops invalid keys", () => {
    expect(
      buildPiSessionParams({
        threadId: "bb-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          envVars: {
            "BAD.KEY": "ignored",
            TEST_VAR: "123",
          },
        },
      }).shellEnvOverrides,
    ).toEqual({
      BB_THREAD_ID: "bb-thread-1",
      TEST_VAR: "123",
    });
  });

  it("passes contributed variables into Pi session parameters", () => {
    expect(
      buildPiSessionParams({
        threadId: "bb-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: {
          envVars: {
            POOL_E2E_URL: "http://127.0.0.1:3334/plugins/pool-e2e/auth",
          },
        },
      }).shellEnvOverrides,
    ).toMatchObject({
      POOL_E2E_URL: "http://127.0.0.1:3334/plugins/pool-e2e/auth",
    });
  });

  it("maps the bb reasoning ladder onto Pi thinking levels", () => {
    const params = (reasoningLevel: "none" | "high" | "ultracode") =>
      buildPiSessionParams({
        threadId: "bb-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: { reasoningLevel },
      });

    expect(params("none").thinkingLevel).toBe("off");
    expect(params("high").thinkingLevel).toBe("high");
    expect(params("ultracode")).not.toHaveProperty("thinkingLevel");
  });

  it("routes instructions by mode", () => {
    const withMode = (instructionMode: "append" | "replace") =>
      buildPiSessionParams({
        threadId: "bb-thread-1",
        cwd: "/tmp/worktree",
        instructionMode,
        options: { instructions: "  Focus on the failing tests first.  " },
      });

    expect(withMode("append")).toMatchObject({
      appendSystemPrompt: "Focus on the failing tests first.",
    });
    expect(withMode("append")).not.toHaveProperty("baseInstructions");
    expect(withMode("replace")).toMatchObject({
      baseInstructions: "Focus on the failing tests first.",
    });
    expect(withMode("replace")).not.toHaveProperty("appendSystemPrompt");
  });

  it("maps the fast tier onto Cursor model ids", () => {
    const params = (model: string, serviceTier: "default" | "fast") =>
      buildPiSessionParams({
        threadId: "bb-thread-1",
        cwd: "/tmp/worktree",
        instructionMode: "append",
        options: { model, serviceTier },
      });

    expect(params("cursor/composer-2.5", "fast").model).toBe(
      "cursor/composer-2.5-fast",
    );
    expect(params("cursor/composer-2.5-fast", "fast").model).toBe(
      "cursor/composer-2.5-fast",
    );
    expect(params("openai/gpt-5.4", "fast").model).toBe("openai/gpt-5.4");
    expect(params("cursor/composer-2.5", "default").model).toBe(
      "cursor/composer-2.5",
    );
  });
});
