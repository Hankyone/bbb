import type { HostDaemonOnlineRpcRequestMessage } from "@bb/host-daemon-contract";
import {
  HTML_PREVIEW_SCROLL_PARAM,
  LOCAL_FILE_GRANT_CONTENT_TYPE,
  LOCAL_FILE_READER_HEADER,
  formatLocalFileReader,
} from "@bb/server-contract";
import { describe, expect, it } from "vitest";
import {
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import { readJson } from "../helpers/json.js";
import { seedHostSession, seedPrimaryHost } from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";

const REVISION = "a".repeat(64);
const TICKET = "b".repeat(64);
const KEY_HASH = "c".repeat(64);

type HostCommand = HostDaemonOnlineRpcRequestMessage["command"];

async function withMachine(
  run: (args: {
    commands: HostCommand[];
    hostId: string;
    read(path: string, init?: RequestInit, as?: string): Promise<Response>;
  }) => Promise<void>,
  onGrant?: () => HostRpcHandlerResult,
) {
  await withTestHarness(async (harness) => {
    const { host, session } = seedHostSession(harness.deps);
    seedPrimaryHost(harness.deps, host.id);
    const commands: HostCommand[] = [];
    registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: ({ command }) => {
        commands.push(command);
        if (
          command.type !== "host.grant_local_file" &&
          command.type !== "host.read_file_chunk"
        ) {
          throw new Error(`Unexpected command ${command.type}`);
        }
        const file = {
          path: command.path,
          sizeBytes: 20,
          modifiedAtMs: 1234,
          mimeType: command.path.endsWith(".html") ? "text/html" : "video/mp4",
          revision: REVISION,
        };
        if (command.type === "host.grant_local_file") {
          return (
            onGrant?.() ?? {
              ok: true,
              result: {
                ...file,
                ticket: command.knownRevisions.includes(REVISION)
                  ? null
                  : TICKET,
              },
            }
          );
        }
        return {
          ok: true,
          result: {
            ...file,
            offset: command.offset,
            content: new Uint8Array(
              Buffer.alloc(20, "v").subarray(
                command.offset,
                command.offset + command.length,
              ),
            ),
          },
        };
      },
    });
    await run({
      commands,
      hostId: host.id,
      read: async (path, init = {}, as = host.id) =>
        harness.app.request(`/api/v1/hosts/${host.id}/files/${path}`, {
          ...init,
          headers: {
            ...(init.headers as Record<string, string>),
            [LOCAL_FILE_READER_HEADER]: formatLocalFileReader({
              hostId: as,
              keyHash: KEY_HASH,
            }),
          },
        }),
    });
  });
}

describe("a file on the machine the desktop app runs on", () => {
  it("answers with a permission for the checked file instead of its bytes", async () => {
    await withMachine(async ({ commands, read }) => {
      const response = await read("home/clip.mp4", {
        headers: { range: "bytes=4-" },
      });
      expect(response.headers.get("content-type")).toBe(
        LOCAL_FILE_GRANT_CONTENT_TYPE,
      );
      expect(response.headers.get("cache-control")).toBe(
        "no-store, no-transform",
      );
      const grant = (await readJson(response)) as { headers: string[][] };
      expect(grant).toMatchObject({
        ticket: TICKET,
        status: 206,
        offset: 4,
        length: 16,
      });
      expect(Object.fromEntries(grant.headers)).toMatchObject({
        "cache-control": "private, no-cache",
        "content-range": "bytes 4-19/20",
        "content-security-policy": "sandbox allow-scripts",
        "content-type": "video/mp4",
        etag: `"file-${REVISION}"`,
        "x-content-type-options": "nosniff",
      });
      expect(commands).toEqual([
        {
          type: "host.grant_local_file",
          path: "/home/clip.mp4",
          rootPath: "/",
          knownRevisions: [],
          keyHash: KEY_HASH,
        },
      ]);
    });
  });

  it("answers unchanged files and HEAD itself, with the same label", async () => {
    await withMachine(async ({ commands, read }) => {
      const label = `"file-${REVISION}"`;
      const unchanged = await read("home/page.html", {
        headers: { "if-none-match": `W/${label}` },
      });
      expect(unchanged.status).toBe(304);
      expect(unchanged.headers.get("etag")).toBe(label);
      expect(unchanged.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts",
      );
      const head = await read("home/page.html", { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("etag")).toBe(label);
      expect(commands.map(({ type }) => type)).toEqual([
        "host.grant_local_file",
        "host.read_file_chunk",
      ]);
    });
  });

  it("sends the bytes itself to any other machine", async () => {
    await withMachine(async ({ commands, read }) => {
      const response = await read("home/clip.mp4", {}, "host_other");
      expect(await response.text()).toBe("v".repeat(20));
      expect(commands.map(({ type }) => type)).toEqual([
        "host.read_file_chunk",
      ]);
    });
  });

  it("sends a side-panel page itself, because it adds to the file", async () => {
    await withMachine(async ({ commands, read }) => {
      const response = await read(
        `home/page.html?${HTML_PREVIEW_SCROLL_PARAM}=1`,
      );
      expect(response.headers.get("content-type")).toContain("text/html");
      const body = await response.text();
      expect(body.startsWith("v".repeat(20))).toBe(true);
      expect(body).toContain("<script>");
      expect(commands.map(({ type }) => type)).toEqual([
        "host.read_file_chunk",
      ]);
    });
  });

  it("sends the bytes itself when the machine gives no permission", async () => {
    await withMachine(
      async ({ read }) => {
        const response = await read("home/clip.mp4");
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toBe("video/mp4");
        expect(await response.text()).toBe("v".repeat(20));
      },
      () => ({
        ok: false,
        errorCode: "command_failed",
        errorMessage: "No desktop app is connected on this machine",
      }),
    );
  });
});
