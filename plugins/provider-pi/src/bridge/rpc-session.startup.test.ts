import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { PI_BRIDGE_ARGS_ENV, PI_BRIDGE_COMMAND_ENV } from "./rpc-child.js";
import { PiRpcSession } from "./rpc-session.js";

it.each([false, true])(
  "uses the readiness deadline for the initial state request (expires: %s)",
  async (expires) => {
    const directory = mkdtempSync(join(tmpdir(), "bb-pi-startup-"));
    const requested = join(directory, "requested");
    const script = `
    const fs = require("node:fs");
    const channel = require("node:net").connect(process.env.BB_PI_BRIDGE_CHANNEL);
    channel.write(process.env.BB_PI_BRIDGE_CHANNEL_TOKEN + "\\n");
    const input = require("node:readline").createInterface({input: process.stdin});
    input.on("line", line => {
      const request = JSON.parse(line);
      if (request.type !== "get_state") return;
      fs.writeFileSync(${JSON.stringify(requested)}, "requested");
      setTimeout(() => {
        channel.write(JSON.stringify({kind: "ready"}) + "\\n");
        process.stdout.write(JSON.stringify({type: "response", id: request.id, success: true, data: {model: {provider: "test", id: "test"}, isStreaming: false, isCompacting: false}}) + "\\n");
      }, 1500);
    });
    input.on("close", () => process.exit(0));
  `;
    vi.stubEnv(PI_BRIDGE_COMMAND_ENV, process.execPath);
    vi.stubEnv(PI_BRIDGE_ARGS_ENV, JSON.stringify(["-e", script, "--"]));
    vi.stubEnv("BB_PI_BRIDGE_READINESS_TIMEOUT_MS", "60000");
    const session = new PiRpcSession(
      {
        cwd: directory,
        sessionFilePath: join(directory, "session.jsonl"),
        sessionDir: directory,
        scratchDir: directory,
        extensionPath: join(directory, "extension.mjs"),
        recordThreadId: "thr_startup",
        noSession: true,
      },
      async () => ({ content: "", isError: true }),
      () => undefined,
      () => undefined,
    );
    const realSetTimeout = setTimeout;
    vi.useFakeTimers();
    let settled = false;
    const outcome = session.start().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    void outcome.then(() => {
      settled = true;
    });
    try {
      for (let attempts = 0; !existsSync(requested); attempts++) {
        if (attempts > 500) throw new Error("Pi did not receive get_state");
        await new Promise((resolve) => realSetTimeout(resolve, 10));
      }
      await vi.advanceTimersByTimeAsync(expires ? 60001 : 30001);
      if (expires) {
        expect(await outcome).toMatchObject({
          ok: false,
          error: expect.objectContaining({
            message: "pi did not answer get_state in time",
          }),
        });
      } else {
        expect(settled).toBe(false);
        expect(await outcome).toEqual({ ok: true });
      }
    } finally {
      vi.useRealTimers();
      session.kill();
      vi.unstubAllEnvs();
      rmSync(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    }
  },
);
